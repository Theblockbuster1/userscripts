// ==UserScript==
// @name         Ultimate Guitar Print Preview
// @namespace    ug-print-preview
// @version      1.2.1
// @description  Open Ultimate Guitar's print preview, finish any truncated tab from the main page, then Print or Open PDF from the preview.
// @author       Theblockbuster1
// @homepageURL  https://github.com/Theblockbuster1/userscripts
// @downloadURL  https://github.com/Theblockbuster1/userscripts/raw/main/ultimate-guitar-print-preview.user.js
// @updateURL    https://github.com/Theblockbuster1/userscripts/raw/main/ultimate-guitar-print-preview.user.js
// @match        https://tabs.ultimate-guitar.com/*
// @match        https://www.ultimate-guitar.com/tab/*
// @match        https://ultimate-guitar.com/tab/*
// @run-at       document-idle
// @grant        none
// @require      https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js
// ==/UserScript==

(function () {
  "use strict";

  const ROOT_ID = "ug-print-preview-root";
  const STYLE_ID = "ug-print-preview-style";
  const PDF_OVERLAY_ID = "ug-print-preview-pdf-overlay";
  const PAGE_ACTION_LABEL = "Print / Download";
  const OPEN_PDF_LABEL = "Open PDF";
  const TAB_LINE = /^\s*[eBGDAE]\s*\|/i;
  const PAGE_ACTION = /^(print|download pdf|print \/ download)$/i;
  const PREVIEW_PRINT = /^(print|print \/ download)$/i;
  const PREVIEW_PDF = /^(download pdf|open pdf)$/i;
  const HTML2CANVAS_SRC = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";

  let printing = false;
  let openingPdf = false;
  let rewriting = false;

  function normalizeTab(text) {
    return String(text || "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, "");
  }

  function buttonLabel(button) {
    return (button.innerText || button.textContent || button.getAttribute("aria-label") || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function preTextWithBreaks(pre) {
    const leaves = [...pre.querySelectorAll("span")].filter((span) => !span.querySelector("span"));
    if (leaves.length) return leaves.map((span) => span.textContent).join("\n");
    return pre.textContent || "";
  }

  function remainderAfter(fullText, prefixText) {
    const full = String(fullText || "").replace(/\r\n/g, "\n");
    const prefixNorm = normalizeTab(prefixText);
    const fullNorm = normalizeTab(full);
    if (!prefixNorm || !fullNorm.startsWith(prefixNorm)) return null;
    if (fullNorm === prefixNorm) return "";

    let seen = 0;
    let i = 0;
    while (i < full.length && seen < prefixNorm.length) {
      if (!/\s/.test(full[i])) seen += 1;
      i += 1;
    }
    return full.slice(i).replace(/^\n+/, "");
  }

  function mainTabPre() {
    return (
      document.querySelector(".js-tab-text pre") ||
      [...document.querySelectorAll("pre")].find((pre) => !pre.closest("[data-print-modal-page]") && !pre.closest("#" + ROOT_ID))
    );
  }

  function previewPages() {
    const pages = [...document.querySelectorAll("[data-print-modal-page]")];
    const hidden = pages.filter((page) => !page.closest("[role='dialog']"));
    return hidden.length ? hidden : pages;
  }

  function waitFor(predicate, timeoutMs) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const value = predicate();
        if (value) {
          resolve(value);
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          resolve(null);
          return;
        }
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  function copyCanvases(sourceRoot, cloneRoot) {
    const source = sourceRoot.querySelectorAll("canvas");
    const clones = cloneRoot.querySelectorAll("canvas");
    source.forEach((canvas, index) => {
      const clone = clones[index];
      if (!clone) return;
      clone.width = canvas.width;
      clone.height = canvas.height;
      const ctx = clone.getContext("2d");
      if (ctx) ctx.drawImage(canvas, 0, 0);
    });
  }

  function lastTabLines(text) {
    const lines = String(text || "")
      .replace(/\r\n/g, "\n")
      .split("\n");
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const staff = [];
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (TAB_LINE.test(lines[i])) staff.unshift(lines[i]);
      else break;
    }
    return staff;
  }

  function completeOpenStaff(previewText, mainText) {
    const staff = lastTabLines(previewText);
    if (!staff.length || staff.length >= 6) return "";

    const mainLines = String(mainText || "")
      .replace(/\r\n/g, "\n")
      .split("\n");
    const needle = staff.map((line) => line.trim()).join("\n");
    const haystack = mainLines.map((line) => line.trim()).join("\n");
    const at = haystack.lastIndexOf(needle);
    if (at < 0) return "";

    const startLine = haystack.slice(0, at).split("\n").length - 1;
    const completed = [];
    for (let i = startLine + staff.length; i < mainLines.length && completed.length + staff.length < 6; i += 1) {
      if (!TAB_LINE.test(mainLines[i]) && mainLines[i].trim()) break;
      if (TAB_LINE.test(mainLines[i])) completed.push(mainLines[i]);
    }
    return completed.join("\n");
  }

  function appendTextToPre(pre, extra) {
    if (!pre || !extra) return;
    const block = document.createElement("span");
    block.className = "ug-print-preview-rest";
    block.textContent = extra.startsWith("\n") ? extra : "\n" + extra;
    pre.appendChild(block);
  }

  function completePreviewFromMainPage(cloneRoot) {
    const mainPre = mainTabPre();
    if (!mainPre) return;

    const pres = [...cloneRoot.querySelectorAll("pre")];
    if (!pres.length) {
      const fallback = document.createElement("pre");
      fallback.textContent = mainPre.textContent;
      cloneRoot.appendChild(fallback);
      return;
    }

    const previewText = pres.map((pre) => preTextWithBreaks(pre)).join("\n");
    const mainText = mainPre.innerText || mainPre.textContent;
    const lastPre = pres[pres.length - 1];

    const staffRest = completeOpenStaff(previewText, mainText);
    if (staffRest) appendTextToPre(lastPre, staffRest);

    const updatedPreview = [...cloneRoot.querySelectorAll("pre")].map((pre) => preTextWithBreaks(pre)).join("\n");
    const rest = remainderAfter(mainText, updatedPreview);
    if (rest) appendTextToPre(lastPre, rest);
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      #${ROOT_ID} {
        position: absolute;
        left: -12000px;
        top: 0;
        display: block;
        visibility: hidden;
      }
      #${ROOT_ID}.ug-print-preview-capture {
        left: 0;
        visibility: visible;
        z-index: -1;
      }
      #${ROOT_ID} .ug-print-preview-page {
        background: #fff;
        color: #212121;
        box-sizing: border-box;
        break-after: page;
        page-break-after: always;
      }
      #${ROOT_ID} .ug-print-preview-page:last-child {
        break-after: auto;
        page-break-after: auto;
      }
      #${ROOT_ID} pre,
      #${ROOT_ID} .ug-print-preview-rest {
        white-space: pre;
        font-family: "Roboto Mono", "Courier New", monospace;
      }
      #${PDF_OVERLAY_ID} {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        background: #525659;
        display: flex;
        flex-direction: column;
      }
      #${PDF_OVERLAY_ID} .ug-pdf-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 16px;
        background: #323639;
        color: #fff;
        font: 14px/1.4 sans-serif;
      }
      #${PDF_OVERLAY_ID} .ug-pdf-toolbar button {
        border: 0;
        border-radius: 4px;
        padding: 6px 12px;
        background: #fff;
        color: #212121;
        cursor: pointer;
      }
      #${PDF_OVERLAY_ID} iframe {
        flex: 1;
        width: 100%;
        border: 0;
        background: #525659;
      }
      @media print {
        html, body {
          background: #fff !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        body > *:not(#${ROOT_ID}) {
          display: none !important;
        }
        #${ROOT_ID} {
          position: static !important;
          left: auto !important;
          display: block !important;
          visibility: visible !important;
        }
        #${ROOT_ID} a {
          color: inherit !important;
          text-decoration: none !important;
        }
        @page {
          margin: 10mm;
        }
      }
    `;
    document.documentElement.appendChild(style);
  }

  function setButtonLabel(button, label) {
    const span = [...button.querySelectorAll("span")].find((node) => {
      const text = (node.textContent || "").trim();
      return PAGE_ACTION.test(text) || PREVIEW_PDF.test(text) || text === PAGE_ACTION_LABEL || text === OPEN_PDF_LABEL;
    });
    if (span) {
      if (span.textContent !== label) span.textContent = label;
      return;
    }
    if (buttonLabel(button) !== label) button.textContent = label;
  }

  function rewriteButtons() {
    if (rewriting) return;
    rewriting = true;
    try {
      [...document.querySelectorAll("button")].forEach((button) => {
        if (button.closest("#" + ROOT_ID)) return;
        const label = buttonLabel(button);
        const inDialog = !!button.closest("[role='dialog']");

        if (inDialog) {
          if (PREVIEW_PDF.test(label)) {
            button.removeAttribute("data-ug-print-download-hidden");
            button.setAttribute("data-ug-open-pdf", "true");
            setButtonLabel(button, OPEN_PDF_LABEL);
            return;
          }
          if (PREVIEW_PRINT.test(label)) setButtonLabel(button, "Print");
          return;
        }

        if (PAGE_ACTION.test(label)) setButtonLabel(button, PAGE_ACTION_LABEL);
      });
    } finally {
      rewriting = false;
    }
  }

  function previewButton(el) {
    if (!el || el.closest("#" + ROOT_ID)) return null;
    const button = el.closest("button");
    if (!button || !button.closest("[role='dialog']")) return null;
    return button;
  }

  function isPreviewPrintButton(el) {
    const button = previewButton(el);
    return !!button && PREVIEW_PRINT.test(buttonLabel(button));
  }

  function isPreviewOpenPdfButton(el) {
    const button = previewButton(el);
    if (!button) return false;
    return button.getAttribute("data-ug-open-pdf") === "true" || PREVIEW_PDF.test(buttonLabel(button));
  }

  function closeUgModal() {
    const dismiss = document.querySelector("[role='dialog'] button[aria-label='Dismiss']");
    if (dismiss) dismiss.click();
  }

  async function ensurePreviewPages() {
    if (previewPages().length) return previewPages();
    const pages = await waitFor(() => {
      const found = previewPages();
      return found.length ? found : null;
    }, 5000);
    return pages || [];
  }

  function buildPrintRoot(pages) {
    document.getElementById(ROOT_ID)?.remove();

    const root = document.createElement("div");
    root.id = ROOT_ID;

    if (pages.length) {
      pages.forEach((page) => {
        const wrap = document.createElement("div");
        wrap.className = "ug-print-preview-page";
        const clone = page.cloneNode(true);
        clone.removeAttribute("inert");
        clone.removeAttribute("aria-hidden");
        copyCanvases(page, clone);
        wrap.appendChild(clone);
        root.appendChild(wrap);
      });
    } else {
      const wrap = document.createElement("div");
      wrap.className = "ug-print-preview-page";
      const title = document.querySelector("h1");
      if (title) {
        const heading = document.createElement("h1");
        heading.textContent = title.textContent;
        wrap.appendChild(heading);
      }
      root.appendChild(wrap);
    }

    document.body.appendChild(root);
    completePreviewFromMainPage(root);
    return root;
  }

  function cleanupPrintRoot() {
    document.getElementById(ROOT_ID)?.remove();
    printing = false;
    openingPdf = false;
  }

  async function printPreviewOnly() {
    if (printing || openingPdf) return;
    printing = true;
    ensureStyles();

    try {
      const pages = await ensurePreviewPages();
      buildPrintRoot(pages);
      closeUgModal();

      const cleanup = () => {
        window.removeEventListener("afterprint", cleanup);
        cleanupPrintRoot();
      };
      window.addEventListener("afterprint", cleanup);
      window.print();
      setTimeout(() => {
        if (document.getElementById(ROOT_ID)) cleanupPrintRoot();
      }, 60000);
    } catch (error) {
      cleanupPrintRoot();
      throw error;
    }
  }

  function loadHtml2Canvas() {
    if (typeof window.html2canvas === "function") return Promise.resolve(window.html2canvas);
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = HTML2CANVAS_SRC;
      script.onload = () => {
        if (typeof window.html2canvas === "function") resolve(window.html2canvas);
        else reject(new Error("html2canvas failed to load"));
      };
      script.onerror = () => reject(new Error("html2canvas failed to load"));
      document.documentElement.appendChild(script);
    });
  }

  function dataUrlToBytes(dataUrl) {
    const binary = atob(dataUrl.split(",")[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function buildPdf(pages) {
    const encoder = new TextEncoder();
    const chunks = [];
    const offsets = [0];
    let offset = 0;

    const push = (part) => {
      const bytes = typeof part === "string" ? encoder.encode(part) : part;
      chunks.push(bytes);
      offset += bytes.length;
    };

    const mark = () => {
      offsets.push(offset);
    };

    push("%PDF-1.4\n");

    const pageCount = pages.length;
    const pageIds = [];
    let nextId = 3;
    for (let i = 0; i < pageCount; i += 1) {
      pageIds.push({ page: nextId, content: nextId + 1, image: nextId + 2 });
      nextId += 3;
    }

    mark();
    push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    mark();
    push(`2 0 obj\n<< /Type /Pages /Count ${pageCount} /Kids [${pageIds.map((id) => `${id.page} 0 R`).join(" ")}] >>\nendobj\n`);

    pages.forEach((page, index) => {
      const ids = pageIds[index];
      const width = page.pdfWidth;
      const height = page.pdfHeight;

      mark();
      push(
        `${ids.page} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${ids.content} 0 R /Resources << /XObject << /Im${index} ${ids.image} 0 R >> >> >>\nendobj\n`
      );

      const stream = `q\n${width} 0 0 ${height} 0 0 cm\n/Im${index} Do\nQ\n`;
      mark();
      push(`${ids.content} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`);

      mark();
      push(
        `${ids.image} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.pxWidth} /Height ${page.pxHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`
      );
      push(page.jpeg);
      push("\nendstream\nendobj\n");
    });

    const xrefStart = offset;
    push(`xref\n0 ${offsets.length}\n`);
    push("0000000000 65535 f \n");
    for (let i = 1; i < offsets.length; i += 1) {
      push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
    }
    push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

    const blobBytes = new Uint8Array(offset);
    let cursor = 0;
    chunks.forEach((chunk) => {
      blobBytes.set(chunk, cursor);
      cursor += chunk.length;
    });
    return new Blob([blobBytes], { type: "application/pdf" });
  }

  async function renderPreviewPdf(root) {
    const html2canvas = await loadHtml2Canvas();
    root.classList.add("ug-print-preview-capture");
    const pages = [...root.querySelectorAll(".ug-print-preview-page")];
    const rendered = [];

    try {
      for (const page of pages) {
        const canvas = await html2canvas(page, {
          backgroundColor: "#ffffff",
          scale: 2,
          useCORS: true,
          logging: false,
        });
        const pdfWidth = 595.28;
        rendered.push({
          jpeg: dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.92)),
          pxWidth: canvas.width,
          pxHeight: canvas.height,
          pdfWidth,
          pdfHeight: pdfWidth * (canvas.height / canvas.width),
        });
      }
    } finally {
      root.classList.remove("ug-print-preview-capture");
    }

    return buildPdf(rendered);
  }

  function pdfViewerHtml(url) {
    return `<!doctype html><html><head><title>Tab PDF</title><style>html,body{margin:0;height:100%;background:#525659}iframe{border:0;width:100%;height:100%}</style></head><body><iframe src="${url}" title="Tab PDF"></iframe></body></html>`;
  }

  function showPdfOverlay(url) {
    document.getElementById(PDF_OVERLAY_ID)?.remove();
    const overlay = document.createElement("div");
    overlay.id = PDF_OVERLAY_ID;
    overlay.innerHTML = `<div class="ug-pdf-toolbar"><span>Tab PDF</span><button type="button">Close</button></div><iframe title="Tab PDF" src="${url}"></iframe>`;
    overlay.querySelector("button").addEventListener("click", () => {
      overlay.remove();
      URL.revokeObjectURL(url);
    });
    document.body.appendChild(overlay);
  }

  function showPdf(blob, pdfWindow) {
    const url = URL.createObjectURL(blob);
    if (pdfWindow && !pdfWindow.closed) {
      try {
        pdfWindow.document.open();
        pdfWindow.document.write(pdfViewerHtml(url));
        pdfWindow.document.close();
        return;
      } catch (error) {
        try {
          pdfWindow.location.replace(url);
          return;
        } catch (replaceError) {
          pdfWindow.close();
        }
      }
    }
    showPdfOverlay(url);
  }

  async function openPreviewPdf() {
    if (printing || openingPdf) return;
    openingPdf = true;
    ensureStyles();

    const pdfWindow = window.open("", "_blank");
    if (pdfWindow) {
      pdfWindow.document.write("<!doctype html><title>Opening PDF…</title><p style='font-family:sans-serif;padding:24px'>Preparing PDF…</p>");
      pdfWindow.document.close();
    }

    try {
      const pages = await ensurePreviewPages();
      const root = buildPrintRoot(pages);
      const blob = await renderPreviewPdf(root);
      showPdf(blob, pdfWindow);
      cleanupPrintRoot();
    } catch (error) {
      if (pdfWindow) pdfWindow.close();
      cleanupPrintRoot();
      throw error;
    }
  }

  ensureStyles();
  rewriteButtons();

  const observer = new MutationObserver(() => rewriteButtons());
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  function isPreviewHandledButton(el) {
    return isPreviewOpenPdfButton(el) || isPreviewPrintButton(el);
  }

  function blockPreviewEvent(event) {
    if (!isPreviewHandledButton(event.target)) return false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    return true;
  }

  ["pointerdown", "mousedown", "pointerup", "mouseup"].forEach((type) => {
    document.addEventListener(type, blockPreviewEvent, true);
  });

  document.addEventListener(
    "click",
    (event) => {
      if (!blockPreviewEvent(event)) return;
      if (printing || openingPdf) return;
      if (isPreviewOpenPdfButton(event.target)) {
        openPreviewPdf();
        return;
      }
      printPreviewOnly();
    },
    true
  );
})();
