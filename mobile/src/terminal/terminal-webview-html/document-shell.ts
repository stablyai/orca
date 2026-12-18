import { terminalDocumentMarkup, type TerminalSelectionMenuLabels } from './document-markup'
import { TERMINAL_DOCUMENT_STYLE } from './document-style'
import {
  TERMINAL_NERD_FONT_CSS,
  TERMINAL_SYMBOLS_FONT_CSS,
  XTERM_ENGINE_CSS
} from '../document/terminal-webview-engine-css.generated'
import { XTERM_ENGINE_JS } from '../document/terminal-webview-engine.generated'

export function terminalHtmlDocumentShell(labels?: TerminalSelectionMenuLabels): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<script>
window.__engineErrors = [];
window.onerror = function(msg) {
  // Why: a degraded engine can throw per frame; cap so the capture buffer
  // and downstream reporting stay bounded for the document's lifetime.
  if (window.__engineErrors.length < 20) window.__engineErrors.push(String(msg));
};
</script>
<style>${XTERM_ENGINE_CSS}</style>
<style>${TERMINAL_NERD_FONT_CSS}</style>
<style>${TERMINAL_SYMBOLS_FONT_CSS}</style>
<style>
${TERMINAL_DOCUMENT_STYLE}
</style>
</head>
<body>
${terminalDocumentMarkup(labels)}
<script>${XTERM_ENGINE_JS}</script>
<script>
`
}

export const TERMINAL_HTML_DOCUMENT_SHELL = terminalHtmlDocumentShell()
