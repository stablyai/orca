// Export needs paper layouts without sticky chrome or hover affordances; keep it independent of live app styles.
export const EXPORT_CSS = `
* { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #1f2328;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial,
    sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
  font-size: 14px;
  line-height: 1.6;
}

.orca-export-root {
  padding: 0;
  max-width: 100%;
}

.orca-export-root h1,
.orca-export-root h2,
.orca-export-root h3,
.orca-export-root h4,
.orca-export-root h5,
.orca-export-root h6 {
  font-weight: 600;
  line-height: 1.25;
  margin-top: 1.5em;
  margin-bottom: 0.5em;
}

.orca-export-root h1 { font-size: 1.9em; }
.orca-export-root h2 { font-size: 1.5em; }
.orca-export-root h3 { font-size: 1.25em; }
.orca-export-root h4 { font-size: 1em; }

.orca-export-root p,
.orca-export-root blockquote,
.orca-export-root ul,
.orca-export-root ol,
.orca-export-root pre,
.orca-export-root table {
  margin-top: 0;
  margin-bottom: 1em;
}

.orca-export-root a {
  color: #0969da;
  text-decoration: underline;
}

.orca-export-root blockquote {
  padding: 0 1em;
  color: #57606a;
  border-left: 0.25em solid #d0d7de;
}

.orca-export-root [data-callout] {
  margin: 0 0 1em;
  padding: 0 1em;
  border-left: 0.25em solid var(--callout);
}

.orca-export-root [data-callout] > :first-child {
  display: flex;
  align-items: center;
  gap: 0.4em;
  margin-bottom: 0.25em;
  color: var(--callout);
  font-weight: 600;
}

.orca-export-root [data-callout] > :first-child svg { width: 1em; height: 1em; }

.orca-export-root [data-callout="note"] { --callout: #0969da; }
.orca-export-root [data-callout="tip"] { --callout: #1a7f37; }
.orca-export-root [data-callout="important"] { --callout: #8250df; }
.orca-export-root [data-callout="warning"] { --callout: #9a6700; }
.orca-export-root [data-callout="caution"] { --callout: #cf222e; }

.orca-export-root code,
.orca-export-root pre {
  font-family: "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 0.9em;
}

.orca-export-root code {
  background: #f6f8fa;
  padding: 0.2em 0.4em;
  border-radius: 4px;
}

.orca-export-root pre {
  background: #f6f8fa;
  padding: 12px 16px;
  border-radius: 6px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.orca-export-root pre code {
  background: transparent;
  padding: 0;
  border-radius: 0;
  font-size: inherit;
}

.orca-export-root .orca-hl {
  color: var(--orca-hl-light);
}

.orca-export-root svg.pele {
  --pele-bg: #ffffff;
  --pele-fg: #1f2328;
  --pele-fg-on-light: #1f2328;
  --pele-fg-on-dark: #ffffff;
  --pele-muted: #57606a;
  --pele-line: #57606a;
  --pele-surface: #f6f8fa;
  --pele-surface-alt: #eaeef2;
  --pele-border: #d0d7de;
  --pele-accent: #0969da;
  --pele-critical: #cf222e;
}

.orca-export-root table {
  border-collapse: collapse;
  width: 100%;
}

.orca-export-root th,
.orca-export-root td {
  border: 1px solid #d0d7de;
  padding: 6px 12px;
  text-align: left;
}

.orca-export-root th { background: #f6f8fa; }

.orca-export-root img,
.orca-export-root svg {
  max-width: 100%;
  height: auto;
}

.orca-export-root ul,
.orca-export-root ol { padding-left: 2em; }

.orca-export-root li { margin: 0.25em 0; }

.orca-export-root input[type="checkbox"] {
  margin-right: 0.4em;
}

.orca-export-root ul[data-type="taskList"] { padding-left: 0; list-style: none; }
.orca-export-root ul[data-type="taskList"] ul[data-type="taskList"] { padding-left: 0.75em; }
.orca-export-root ul[data-type="taskList"] > li { display: flex; align-items: flex-start; gap: 6px; }
.orca-export-root ul[data-type="taskList"] > li > label {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 1.55em;
}
.orca-export-root ul[data-type="taskList"] > li > label input[type="checkbox"] {
  appearance: none;
  position: relative;
  width: 15px;
  height: 15px;
  margin: 0;
  border: 1.5px solid #8c959f;
  border-radius: 3px;
  background: #ffffff;
  flex-shrink: 0;
}
.orca-export-root ul[data-type="taskList"] > li > label input[type="checkbox"]:checked {
  background: #1f2328;
  border-color: #1f2328;
}
.orca-export-root ul[data-type="taskList"] > li > label input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 4px;
  top: 1px;
  width: 4px;
  height: 8px;
  border: solid #ffffff;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.orca-export-root ul[data-type="taskList"] > li > div { flex: 1; min-width: 0; }
.orca-export-root ul[data-type="taskList"] > li > div > p { margin: 0; }
.orca-export-root ul[data-type="taskList"] > li[data-checked="true"] > div {
  text-decoration: line-through;
  color: #57606a;
}

.orca-export-root .orca-details { margin: 0.85em 0; }
.orca-export-root details.orca-details { padding-left: 0.75em; }
.orca-export-root .orca-details[data-type="details"] { position: relative; padding-left: 1.65em; }
.orca-export-root details.orca-details > summary,
.orca-export-root .orca-details[data-type="details"] summary {
  position: relative;
  list-style: none;
  min-height: 1.6em;
  font-weight: 600;
  line-height: 1.35;
}
.orca-export-root details.orca-details > summary > :is(h1, h2, h3, h4, h5, h6) {
  display: inline;
  margin: 0;
}
.orca-export-root details.orca-details > summary::marker,
.orca-export-root details.orca-details > summary::-webkit-details-marker,
.orca-export-root .orca-details[data-type="details"] summary::-webkit-details-marker {
  content: "";
  display: none;
}
.orca-export-root details.orca-details > summary::after {
  display: inline-block;
  margin-inline-start: 0.35em;
  color: #57606a;
  content: "\\203A";
  font-size: 1.25em;
  line-height: 1;
}
.orca-export-root details.orca-details[open] > summary::after { transform: rotate(90deg); }
.orca-export-root .orca-details[data-type="details"] > button {
  position: absolute;
  top: 0;
  left: 0.15em;
  display: flex;
  width: 1.2em;
  height: 1.6em;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 0;
  background: transparent;
  color: #57606a;
}
.orca-export-root .orca-details[data-type="details"] > button::before {
  content: "\\203A";
  font-size: 1.25em;
  line-height: 1;
}
.orca-export-root .orca-details[data-type="details"].is-open > button::before {
  transform: rotate(90deg);
}
.orca-export-root details.orca-details > div[data-type="detailsContent"],
.orca-export-root .orca-details[data-type="details"] div[data-type="detailsContent"] {
  padding-left: 0.15em;
}
.orca-export-root details.orca-details[data-orca-toggle="heading-1"] > summary,
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-1"] > div > summary {
  font-size: 1.85em;
  font-weight: 700;
  letter-spacing: 0;
  line-height: 1.3;
}
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-1"] > button { height: 2.405em; }
.orca-export-root details.orca-details[data-orca-toggle="heading-2"] > summary,
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-2"] > div > summary {
  font-size: 1.4em;
  line-height: 1.3;
}
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-2"] > button { height: 1.82em; }
.orca-export-root details.orca-details[data-orca-toggle="heading-3"] > summary,
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-3"] > div > summary {
  font-size: 1.15em;
  line-height: 1.3;
}
.orca-export-root details.orca-details[data-orca-toggle="heading-4"] > summary,
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-4"] > div > summary {
  font-size: 1em;
  line-height: 1.3;
}
.orca-export-root details.orca-details[data-orca-toggle="heading-5"] > summary,
.orca-export-root .orca-details[data-type="details"][data-orca-toggle="heading-5"] > div > summary {
  font-size: 0.92em;
  color: #57606a;
  line-height: 1.3;
}

.orca-export-root hr {
  border: 0;
  border-top: 1px solid #d0d7de;
  margin: 1.5em 0;
}

/* Why: the export subtree selection already excludes the big chrome (toolbar,
   search bar, etc.), but in-document affordances like the code-copy button
   and preview annotation controls can still leak. Hide the well-known
   offenders as a belt-and-suspenders defense on top of DOM scrubbing. */
.code-block-copy-btn,
.rich-markdown-code-block-lang,
.markdown-preview-search,
.markdown-annotation-controls,
.rich-markdown-toolbar,
[data-orca-export-hide] {
  display: none !important;
}

.code-block-wrapper,
.rich-markdown-code-block-wrapper {
  position: static !important;
}

@media print {
  pre, code, table, img, svg { page-break-inside: avoid; }
  h1, h2, h3, h4, h5, h6 { page-break-after: avoid; }
}
`
