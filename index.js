/**
 * FIGMA → HTML/CSS SNAPSHOTTER (with caching)
 * -------------------------------------------
 * How to run (PowerShell):
 *
 * 1) Set your token:
 *    $env:FIGMA_TOKEN="YOUR_FIGMA_PERSONAL_ACCESS_TOKEN"
 *
 * 2) Generate:
 *    node index.js YOUR_FILE_KEY
 *
 * Output:
 *   dist/index.html
 *   dist/styles.css
 *   dist/YOUR_FILE_KEY.json  (cached Figma JSON)
 */

import fs from "node:fs";
import path from "node:path";

const FIGMA_API_BASE = "https://api.figma.com/v1";
const OUTPUT_DIR_DEFAULT = "dist";

/* ------------------------------------------------------------------ */
/* Basic cache helpers                                                 */
/* ------------------------------------------------------------------ */

const getCachePath = (fileKey) => path.join(OUTPUT_DIR_DEFAULT, `${fileKey}.json`);

const loadCachedJson = (fileKey) => {
  const cachePath = getCachePath(fileKey);
  if (fs.existsSync(cachePath)) {
    console.log("✅ Using cached Figma JSON:", cachePath);
    return JSON.parse(fs.readFileSync(cachePath, "utf8"));
  }
  return null;
};

const saveCachedJson = (fileKey, data) => {
  fs.mkdirSync(OUTPUT_DIR_DEFAULT, { recursive: true });
  const cachePath = getCachePath(fileKey);
  fs.writeFileSync(cachePath, JSON.stringify(data, null, 2), "utf8");
  console.log("✅ Saved cache to:", cachePath);
};

/* ------------------------------------------------------------------ */
/* Figma API fetch with rate-limit handling                           */
/* ------------------------------------------------------------------ */

const fetchJsonWithRetry = async (url, token, maxRetries = 6) => {
  let attempt = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const res = await fetch(url, {
      headers: { "X-Figma-Token": token }
    });

    if (res.status !== 429) {
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Figma API error ${res.status}: ${text}`);
      }
      return res.json();
    }

    attempt += 1;
    const retryAfter = Number(res.headers.get("Retry-After")) || 0;

    if (attempt > maxRetries) {
      throw new Error(
        "❌ Figma API rate limit hit too many times. Please try again later."
      );
    }

    const backoffMs = retryAfter
      ? retryAfter * 1000
      : Math.min(1000 * 2 ** attempt, 30000);

    console.log(
      `⚠️  429 Rate limit. Waiting ${backoffMs}ms (attempt ${attempt}/${maxRetries})...`
    );

    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }
};

/* ------------------------------------------------------------------ */
/* Load Figma file (cache → API)                                      */
/* ------------------------------------------------------------------ */

const loadFigmaFile = async (fileKey, token) => {
  const cached = loadCachedJson(fileKey);
  if (cached) return cached;

  console.log("🌐 Fetching Figma file from API...");
  const url = `${FIGMA_API_BASE}/files/${fileKey}`;
  const json = await fetchJsonWithRetry(url, token);

  saveCachedJson(fileKey, json);
  return json;
};

/* ------------------------------------------------------------------ */
/* Layout tree transformation                                         */
/* ------------------------------------------------------------------ */

const toLayoutNode = (node, parentX = 0, parentY = 0) => {
  const bbox = node.absoluteBoundingBox || {
    x: 0,
    y: 0,
    width: 0,
    height: 0
  };

  const x = bbox.x - parentX;
  const y = bbox.y - parentY;

  const fills = node.fills || [];
  const strokes = node.strokes || [];
  const strokeWeight = node.strokeWeight;
  const effects = node.effects || [];
  const opacity = node.opacity !== undefined ? node.opacity : 1;

  const cornerRadius =
    node.cornerRadius !== undefined ? node.cornerRadius : null;
  const cornerRadii =
    node.rectangleCornerRadii !== undefined ? node.rectangleCornerRadii : null;

  const padding = {
    top: node.paddingTop || 0,
    bottom: node.paddingBottom || 0,
    left: node.paddingLeft || 0,
    right: node.paddingRight || 0
  };
  const layoutMode = node.layoutMode || null;
  const itemSpacing = node.itemSpacing || 0;

  let text = null;
  if (node.type === "TEXT") {
    text = {
      characters: node.characters || "",
      style: node.style || {}
    };
  }

  const children = (node.children || []).map((child) =>
    toLayoutNode(child, bbox.x, bbox.y)
  );

  return {
    id: node.id,
    name: node.name,
    type: node.type,
    children,
    x,
    y,
    width: bbox.width,
    height: bbox.height,
    fills,
    strokes,
    strokeWeight,
    effects,
    opacity,
    cornerRadius,
    cornerRadii,
    text,
    padding,
    layoutMode,
    itemSpacing
  };
};

const getMainFrameFromFile = (file) => {
  const pages = file.document.children || [];
  const firstPage = pages[0];

  if (!firstPage) {
    throw new Error("❌ No pages found in Figma file.");
  }

  const mainFrame = (firstPage.children || []).find(
    (n) => n.type === "FRAME" && n.name.toLowerCase().includes("frame")
  );

  if (!mainFrame) {
    throw new Error("❌ No main FRAME found in first page.");
  }

  return mainFrame;
};

const buildLayoutRoots = (file) => {
  const mainFrame = getMainFrameFromFile(file);

  return [
    toLayoutNode(
      mainFrame,
      mainFrame.absoluteBoundingBox.x,
      mainFrame.absoluteBoundingBox.y
    )
  ];
};

/* ------------------------------------------------------------------ */
/* Style registry + helpers                                           */
/* ------------------------------------------------------------------ */

const registerStyles = (nodes, registry) => {
  for (const node of nodes) {
    // text
    if (node.type === "TEXT" && node.text?.style) {
      const key = JSON.stringify(node.text.style);
      if (!registry.textStyles.has(key)) {
        registry.textStyles.set(key, {
          id: `ts-${registry.textStyles.size}`,
          style: node.text.style
        });
      }
    }

    // fills
    const visibleFill = (node.fills || []).find((p) => p.visible !== false);
    if (visibleFill) {
      const key = JSON.stringify(visibleFill);
      if (!registry.fills.has(key)) {
        registry.fills.set(key, {
          id: `fs-${registry.fills.size}`,
          paint: visibleFill
        });
      }
    }

    // strokes
    const strokePaint = (node.strokes || []).find((p) => p.visible !== false);
    if (strokePaint && node.strokeWeight) {
      const key = JSON.stringify({ strokePaint, w: node.strokeWeight });
      if (!registry.strokes.has(key)) {
        registry.strokes.set(key, {
          id: `bs-${registry.strokes.size}`,
          paint: strokePaint,
          weight: node.strokeWeight
        });
      }
    }

    registerStyles(node.children, registry);
  }
};

const rgbaFromPaint = (paint) => {
  if (!paint || paint.type !== "SOLID") return "transparent";
  const { r, g, b } = paint.color;
  const a = paint.opacity ?? paint.color.a ?? 1;
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(
    b * 255
  )},${a.toFixed(3)})`;
};

const gradientFromPaint = (paint) => {
  if (!paint?.gradientStops) return null;

  const stops = paint.gradientStops
    .map((s) => {
      const col = rgbaFromPaint({
        type: "SOLID",
        color: s.color,
        opacity: s.color.a
      });
      return `${col} ${Math.round((s.position || 0) * 100)}%`;
    })
    .join(", ");

  if (paint.type === "GRADIENT_LINEAR") {
    return `linear-gradient(90deg, ${stops})`;
  }

  if (paint.type === "GRADIENT_RADIAL") {
    return `radial-gradient(circle, ${stops})`;
  }

  return null;
};

const findTextClassId = (style, registry) => {
  if (!style) return null;
  return registry.textStyles.get(JSON.stringify(style))?.id || null;
};

const findFillClassId = (node, registry) => {
  const f = (node.fills || []).find((p) => p.visible !== false);
  if (!f) return null;
  return registry.fills.get(JSON.stringify(f))?.id || null;
};

const findStrokeClassId = (node, registry) => {
  const s = (node.strokes || []).find((p) => p.visible !== false);
  if (!s || !node.strokeWeight) return null;
  return registry.strokes.get(
    JSON.stringify({ strokePaint: s, w: node.strokeWeight })
  )?.id || null;
};

/* ------------------------------------------------------------------ */
/* CSS generation                                                     */
/* ------------------------------------------------------------------ */

const buildCss = (rootNodes, registry) => {
  registerStyles(rootNodes, registry);

  const globalCss = `
* {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
}
body {
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  background: #111111;
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
}
.page {
  position: relative;
}
.node {
  position: absolute;
  overflow: visible;
}

/* Manually center the "Forgot password" label */
.forgot-center {
  left: 50% !important;
  transform: translateX(-50%) !important;
  text-align: center;
  width: max-content;
}
`.trim();

  const textCss = [...registry.textStyles.values()]
    .map(
      ({ id, style }) => `
.${id} {
  ${style.fontFamily ? `font-family: "${style.fontFamily}", system-ui, sans-serif;` : ""}
  ${style.fontSize ? `font-size: ${style.fontSize}px;` : ""}
  ${style.fontWeight ? `font-weight: ${style.fontWeight};` : ""}
  ${style.lineHeightPx ? `line-height: ${style.lineHeightPx}px;` : ""}
  ${style.letterSpacing ? `letter-spacing: ${style.letterSpacing}px;` : ""}
}
`.trim()
    )
    .join("\n\n");

  const fillsCss = [...registry.fills.values()]
    .map(({ id, paint }) => {
      const grad = gradientFromPaint(paint);
      return `
.${id} {
  ${grad ? `background: ${grad};` : `background-color: ${rgbaFromPaint(paint)};`}
}
`.trim();
    })
    .join("\n\n");

  const strokesCss = [...registry.strokes.values()]
    .map(
      ({ id, paint, weight }) => `
.${id} {
  border: ${weight}px solid ${rgbaFromPaint(paint)};
}
`.trim()
    )
    .join("\n\n");

  return [globalCss, textCss, fillsCss, strokesCss]
    .filter(Boolean)
    .join("\n\n");
};

/* ------------------------------------------------------------------ */
/* HTML helpers                                                       */
/* ------------------------------------------------------------------ */

const escapeHtml = (str) =>
  String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const renderTextNode = (node, registry, classes, styleParts, indent) => {
  const textStyle = node.text.style || {};
  const textAlignRaw = textStyle.textAlignHorizontal || "LEFT";
  const textAlign = textAlignRaw.toLowerCase();

  // Center-align text → stretch container to full width
  if (textAlign === "center") {
    styleParts[0] = "left:0px";
    styleParts[2] = "width:100%";
  }

  const textClass = findTextClassId(textStyle, registry);
  if (textClass) classes.push(textClass);

  const visibleFill = (node.fills || []).find((p) => p.visible !== false);
  let colorStyle = "";
  if (visibleFill && visibleFill.type === "SOLID") {
    colorStyle = `color:${rgbaFromPaint(visibleFill)};`;
  } else {
    colorStyle = "color:#333333;";
  }

  const fontSize = textStyle.fontSize ? `font-size:${textStyle.fontSize}px;` : "";
  const fontWeight = textStyle.fontWeight ? `font-weight:${textStyle.fontWeight};` : "";
  const lineHeight = textStyle.lineHeightPx
    ? `line-height:${textStyle.lineHeightPx}px;`
    : "";
  const letterSpacing = textStyle.letterSpacing
    ? `letter-spacing:${textStyle.letterSpacing}px;`
    : "";

  styleParts.push(
    "display:flex",
    "align-items:center",
    "justify-content:flex-start"
  );

  const textHtml = escapeHtml(node.text.characters);

  return `${indent}<div id="node-${node.id}" class="${classes.join(
    " "
  )}" style="${styleParts.join(";")};">
${indent}  <p style="margin:0;width:100%;white-space:pre-wrap;text-align:${textAlign};${colorStyle}${fontSize}${fontWeight}${lineHeight}${letterSpacing}">
${textHtml}
${indent}  </p>
${indent}</div>`;
};

const renderNodeToHtml = (node, registry, depth = 0) => {
  const indent = "  ".repeat(depth);

  const styleParts = [
    `left:${node.x}px`,
    `top:${node.y}px`,
    `width:${node.width}px`,
    `height:${node.height}px`
  ];

  if (node.opacity !== 1) styleParts.push(`opacity:${node.opacity}`);
  if (node.cornerRadius != null) {
    styleParts.push(`border-radius:${node.cornerRadius}px`);
  }
  if (node.cornerRadii) {
    const [tl, tr, br, bl] = node.cornerRadii;
    styleParts.push(`border-radius:${tl}px ${tr}px ${br}px ${bl}px`);
  }

  const classes = ["node"];

  if (node.name && node.name.toLowerCase().includes("forgot password")) {
    classes.push("forgot-center");
  }

  if (node.type !== "TEXT") {
    const fillClass = findFillClassId(node, registry);
    if (fillClass) classes.push(fillClass);
  }

  const strokeClass = findStrokeClassId(node, registry);
  if (strokeClass) classes.push(strokeClass);

  if (node.type === "TEXT" && node.text) {
    return renderTextNode(node, registry, classes, styleParts, indent);
  }

  const childrenHtml = node.children
    .map((c) => renderNodeToHtml(c, registry, depth + 1))
    .join("\n");

  if (childrenHtml) {
    return `${indent}<div class="${classes.join(
      " "
    )}" style="${styleParts.join(";")}">
${childrenHtml}
${indent}</div>`;
  }

  return `${indent}<div class="${classes.join(
    " "
  )}" style="${styleParts.join(";")}"></div>`;
};

const buildPageSectionHtml = (root, registry) => {
  const rootFill = findFillClassId(root, registry);
  const rootStroke = findStrokeClassId(root, registry);
  const pageClasses = ["page", rootFill, rootStroke].filter(Boolean).join(" ");

  const pageStyle = [
    `width:${root.width}px`,
    `height:${root.height}px`,
    "position:relative",
    ...(root.cornerRadius != null
      ? [`border-radius:${root.cornerRadius}px`, "overflow:hidden"]
      : [])
  ].join(";");

  const childrenHtml = root.children
    .map((c) => renderNodeToHtml(c, registry, 1))
    .join("\n");

  return `<section class="${pageClasses}" style="${pageStyle}">
${childrenHtml}
</section>`;
};

const renderDocumentHtml = (rootNodes, registry) => {
  const pagesHtml = rootNodes.map((root) => buildPageSectionHtml(root, registry)).join("\n");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>Figma Export</title>
  <link rel="stylesheet" href="styles.css"/>
</head>
<body>
${pagesHtml}
</body>
</html>`;
};

/* ------------------------------------------------------------------ */
/* CLI entry                                                          */
/* ------------------------------------------------------------------ */

const runCli = async () => {
  const fileKey = process.argv[2];
  const outDir = process.argv[3] || OUTPUT_DIR_DEFAULT;
  const token = process.env.FIGMA_TOKEN;

  if (!fileKey) {
    console.error("Usage: node index.js <FILE_KEY> [outDir]");
    process.exit(1);
  }
  if (!token) {
    console.error("Error: FIGMA_TOKEN env is not set.");
    process.exit(1);
  }

  console.log("Loading Figma file...");
  const file = await loadFigmaFile(fileKey, token);

  console.log("Building layout tree...");
  const roots = buildLayoutRoots(file);

  const registry = {
    textStyles: new Map(),
    fills: new Map(),
    strokes: new Map()
  };

  console.log("Generating CSS...");
  const css = buildCss(roots, registry);

  console.log("Generating HTML...");
  const html = renderDocumentHtml(roots, registry);

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "styles.css"), css, "utf8");
  fs.writeFileSync(path.join(outDir, "index.html"), html, "utf8");

  console.log(`✅ Done!!Open ${outDir}/index.html`);
};

runCli().catch((err) => {
  console.error(err);
  process.exit(1);
});
