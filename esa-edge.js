// Aliyun ESA Pages Edge Function: handles /f/<ref>/<path> and /api/file
// - Runs on Aliyun Hong Kong / Asia-Pacific edge POPs for fast mainland China access
// - Full parity with Cloudflare Pages Functions (Range 206, ?render=1 sandboxed HTML, ?dl=1 UTF-8 downloads, CORS)
// - Delegates all static site requests to env.Assets.fetch(request)

const OWNER = "wensikai439";
const REPO = "whu-eis-open-source";
const BRANCH = "main";
const RELEASE_TAG = "v1.0-large-files";

const MIME_BY_EXT = {
  ".pdf": "application/pdf",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
  ".rar": "application/vnd.rar",
  ".7z": "application/x-7z-compressed",
  ".mp4": "video/mp4",
  ".epub": "application/epub+zip",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".ipynb": "application/json; charset=utf-8",
  ".m": "text/plain; charset=utf-8",
  ".v": "text/plain; charset=utf-8",
  ".ino": "text/plain; charset=utf-8",
  ".html": "text/plain; charset=utf-8",
  ".htm": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, Content-Type",
  };
}

function getExt(name) {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function sanitizeAsciiFallback(name) {
  const ext = getExt(name).replace(/[^a-z0-9.]/gi, "");
  const ascii = name
    .replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return (ascii || "whu-eis-file") + (ext || "");
}

function encodePathSegments(p) {
  return p.split("/").map(encodeURIComponent).join("/");
}

async function fetchWithFallbacks(urls, method, headers) {
  for (const target of urls) {
    try {
      const res = await fetch(target, { method, headers, redirect: "follow" });
      if (res && (res.ok || res.status === 206)) return res;
    } catch {}
  }
  return null;
}

async function handlePathProxy(request, url, ctx) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders() });
  }

  const rawTail = url.pathname.slice(3);
  const firstSlash = rawTail.indexOf("/");
  if (firstSlash <= 0) return new Response("Invalid path", { status: 400, headers: corsHeaders() });

  const rawRef = rawTail.slice(0, firstSlash);
  const encodedRest = rawTail.slice(firstSlash + 1);
  if (!encodedRest) return new Response("Invalid path", { status: 400, headers: corsHeaders() });

  const isPinnedSha = /^[0-9a-f]{7,40}$/i.test(rawRef);
  const ref = isPinnedSha ? rawRef : BRANCH;

  let decodedRest = "";
  try {
    decodedRest = decodeURIComponent(encodedRest);
  } catch {
    return new Response("Malformed path encoding", { status: 400, headers: corsHeaders() });
  }
  if (decodedRest.includes("..") || decodedRest.startsWith("/") || decodedRest.includes("\\")) {
    return new Response("Invalid path", { status: 400, headers: corsHeaders() });
  }

  const cleanEncodedPath = encodePathSegments(decodedRest);
  const fileName = decodedRest.split("/").pop() || "file";
  const ext = getExt(fileName);
  const renderHtml = url.searchParams.get("render") === "1" && (ext === ".html" || ext === ".htm");
  const rangeHeader = request.headers.get("Range");

  const canUseEdgeCache = isPinnedSha && request.method === "GET" && !rangeHeader && !url.searchParams.has("probe");
  const edgeCache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKeyUrl = url.origin + "/f/" + ref + "/" + cleanEncodedPath + (renderHtml ? "?render=1" : "");

  if (canUseEdgeCache && edgeCache) {
    try {
      const hit = await edgeCache.match(cacheKeyUrl);
      if (hit) return hit;
    } catch {}
  }

  const upstreamHeaders = new Headers();
  upstreamHeaders.set("User-Agent", "WHU-EIS-OpenCourseware-ESA/1.0");
  if (rangeHeader) upstreamHeaders.set("Range", rangeHeader);

  const upstreams = [
    `https://raw.githubusercontent.com/${OWNER}/${REPO}/${ref}/${cleanEncodedPath}`,
    `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@${ref}/${cleanEncodedPath}`,
    `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@${ref}/${cleanEncodedPath}`,
  ];
  const upstreamRes = await fetchWithFallbacks(upstreams, request.method, upstreamHeaders);
  if (!upstreamRes) {
    return new Response("Upstream fetch error", {
      status: 502,
      headers: { ...corsHeaders(), "Cache-Control": "no-store" },
    });
  }

  const outHeaders = new Headers(corsHeaders());
  const detectedMime = renderHtml
    ? "text/html; charset=utf-8"
    : (MIME_BY_EXT[ext] || upstreamRes.headers.get("Content-Type") || "application/octet-stream");

  outHeaders.set("Content-Type", detectedMime);
  outHeaders.set("Accept-Ranges", upstreamRes.headers.get("Accept-Ranges") || "bytes");
  outHeaders.set(
    "Cache-Control",
    isPinnedSha ? "public, max-age=31536000, s-maxage=31536000, immutable" : "public, max-age=3600, s-maxage=3600"
  );

  if (renderHtml) {
    outHeaders.set(
      "Content-Security-Policy",
      "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"
    );
  }

  for (const h of ["Content-Length", "Content-Range", "ETag", "Last-Modified"]) {
    const val = upstreamRes.headers.get(h);
    if (val) outHeaders.set(h, val);
  }

  if (!renderHtml) {
    const asciiFallback = sanitizeAsciiFallback(fileName);
    const utf8Encoded = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, "%2A");
    outHeaders.set("Content-Disposition", `inline; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`);
  }

  const response = new Response(request.method === "HEAD" ? null : upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders,
  });

  if (canUseEdgeCache && edgeCache && response.status === 200) {
    try {
      const p = edgeCache.put(cacheKeyUrl, response.clone());
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
    } catch {}
  }

  return response;
}

async function handleApiFile(request, url) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders() });
  }

  const relPath = url.searchParams.get("path");
  const releaseAsset = url.searchParams.get("release");
  const isDownload = url.searchParams.get("dl") === "1";
  const customName = url.searchParams.get("name");
  const rawRef = url.searchParams.get("ref") || "";
  const isPinnedSha = /^[0-9a-f]{7,40}$/i.test(rawRef);
  const ref = isPinnedSha ? rawRef : BRANCH;

  let upstreams = [];
  let fileName = "file";

  if (relPath) {
    if (relPath.includes("..") || relPath.startsWith("/") || relPath.includes("\\")) {
      return new Response("Invalid path", { status: 400, headers: corsHeaders() });
    }
    const ep = encodePathSegments(relPath);
    upstreams = [
      `https://raw.githubusercontent.com/${OWNER}/${REPO}/${ref}/${ep}`,
      `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@${ref}/${ep}`,
      `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@${ref}/${ep}`,
    ];
    fileName = customName || relPath.split("/").pop() || "file";
  } else if (releaseAsset) {
    if (!/^[A-Za-z0-9._-]+$/.test(releaseAsset)) {
      return new Response("Invalid release asset", { status: 400, headers: corsHeaders() });
    }
    upstreams = [`https://github.com/${OWNER}/${REPO}/releases/download/${RELEASE_TAG}/${encodeURIComponent(releaseAsset)}`];
    fileName = customName || releaseAsset;
  } else {
    return new Response("Missing path or release parameter", { status: 400, headers: corsHeaders() });
  }

  const upstreamHeaders = new Headers();
  upstreamHeaders.set("User-Agent", "WHU-EIS-OpenCourseware-ESA/1.0");
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader) upstreamHeaders.set("Range", rangeHeader);

  const upstreamRes = await fetchWithFallbacks(upstreams, request.method, upstreamHeaders);
  if (!upstreamRes) {
    return new Response("Upstream fetch error", {
      status: 502,
      headers: { ...corsHeaders(), "Cache-Control": "no-store" },
    });
  }

  const outHeaders = new Headers(corsHeaders());
  const ext = getExt(fileName);
  const detectedMime = MIME_BY_EXT[ext] || upstreamRes.headers.get("Content-Type") || "application/octet-stream";
  const isLiveMeta = relPath === "contributors.json";
  const okTtl = isLiveMeta ? 60 : (isPinnedSha ? 31536000 : 86400);

  outHeaders.set("Content-Type", isDownload ? "application/octet-stream" : detectedMime);
  outHeaders.set("Accept-Ranges", upstreamRes.headers.get("Accept-Ranges") || "bytes");
  outHeaders.set(
    "Cache-Control",
    isPinnedSha && !isLiveMeta
      ? `public, max-age=${okTtl}, s-maxage=${okTtl}, immutable`
      : `public, max-age=${okTtl}, s-maxage=${okTtl}`
  );

  for (const h of ["Content-Length", "Content-Range", "ETag", "Last-Modified"]) {
    const val = upstreamRes.headers.get(h);
    if (val) outHeaders.set(h, val);
  }

  const asciiFallback = sanitizeAsciiFallback(fileName);
  const utf8Encoded = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, "%2A");
  outHeaders.set(
    "Content-Disposition",
    `${isDownload ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`
  );

  return new Response(request.method === "HEAD" ? null : upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/f/")) {
      return handlePathProxy(request, url, ctx);
    }
    if (url.pathname === "/api/file") {
      return handleApiFile(request, url);
    }
    if (env && env.Assets && typeof env.Assets.fetch === "function") {
      return env.Assets.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};
