import { translate } from '../../i18n/mobile-i18n'
import { TERMINAL_DOCUMENT_SCRIPT } from './terminal-webview-document-script.generated'
import { TERMINAL_HTML_DOCUMENT_CLOSE } from '../terminal-webview-html/document-close'
import type { TerminalSelectionMenuLabels } from '../terminal-webview-html/document-markup'
import {
  TERMINAL_HTML_DOCUMENT_SHELL,
  terminalHtmlDocumentShell
} from '../terminal-webview-html/document-shell'
import type { TerminalFontStyle } from '../preferences/terminal-font-style'
import { terminalBundledFontCss } from '../fonts/terminal-bundled-font-css'

// Generate native script from the same modules embedded pages import.
export const XTERM_HTML = [
  TERMINAL_HTML_DOCUMENT_SHELL,
  TERMINAL_DOCUMENT_SCRIPT,
  TERMINAL_HTML_DOCUMENT_CLOSE
].join('')

// Seed scale/style/visibility in page source before document startup can read them; inline only the picked font.
export function xtermWebViewSource(start: {
  textScale: number
  fontStyle: TerminalFontStyle
  shown: boolean
  webgl?: boolean
  selectionLabels?: TerminalSelectionMenuLabels
}) {
  const startValues =
    `window.__orcaTerminalTextScale = ${JSON.stringify(start.textScale)};\n` +
    `window.__orcaTerminalFontStyle = ${JSON.stringify(start.fontStyle)};\n` +
    `window.__orcaTerminalShown = ${JSON.stringify(start.shown)};\n`
  const webglInit =
    typeof start.webgl === 'boolean'
      ? `window.__orcaTerminalWebgl = ${JSON.stringify(start.webgl)};\n`
      : ''
  const selectionLabels = start.selectionLabels ?? {
    copy: translate('common.copy', 'Copy'),
    selectAll: translate('session.terminalSelection.selectAll', 'Select all')
  }
  const baseShell = terminalHtmlDocumentShell(selectionLabels)
  const fontCss = terminalBundledFontCss(start.fontStyle.font)
  const shell = fontCss
    ? baseShell.replace(
        '</head>',
        () => `<style data-orca-terminal-font="${start.fontStyle.font}">${fontCss}</style>\n</head>`
      )
    : baseShell
  const headValues = `${startValues}${webglInit}`
  return {
    html: [shell, headValues, TERMINAL_DOCUMENT_SCRIPT, TERMINAL_HTML_DOCUMENT_CLOSE].join('')
  }
}
