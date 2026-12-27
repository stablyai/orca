import { frameTextZoom } from '../../platform/web-document/frame-text-zoom'
import type { TerminalDocumentCore, TerminalDocumentTerminal } from './document-terminal-shape'

// Android WebView's text zoom follows the system font size and scales DOM font-size and line-height,
// but xterm sizes cells from canvas metrics, so its DOM renderer's glyphs would outgrow their rows.

// Android WebView's default minimum font size; Blink raises smaller specified sizes to it before text zoom.
const WEBVIEW_MINIMUM_FONT_PX = 8

const UNZOOMED_CLASS = 'orca-text-unzoomed'

type TerminalTextUnzoom = { fontSize: number; lineHeight: number; zoom: number }

type UnzoomableTerminal = Pick<TerminalDocumentTerminal, 'onRender'> & {
  readonly options: { readonly fontSize: number }
  readonly _core?: Pick<TerminalDocumentCore, '_renderService'>
  readonly element?: {
    readonly style: Pick<CSSStyleDeclaration, 'setProperty'>
    readonly classList: Pick<DOMTokenList, 'add'>
  }
}

// CSS zoom takes over only where dividing out the text zoom would fall under the minimum font size.
export function terminalTextUnzoom(
  fontPx: number,
  cellHeightPx: number,
  textZoom: number
): TerminalTextUnzoom {
  const fontSize = Math.max(fontPx / textZoom, WEBVIEW_MINIMUM_FONT_PX)
  const zoom = fontPx / (fontSize * textZoom)
  return { fontSize, lineHeight: cellHeightPx / (zoom * textZoom), zoom }
}

// Outranks xterm's `.xterm-dom-renderer-owner-N .xterm-rows span` font rule; predictive echo cells inherit the
// overlay layer's inline font, so they need the same sizes to match the committed text they stand in for.
export function unzoomedTerminalTextStyle(prefix: string) {
  const unzoomed = `${prefix} .xterm.${UNZOOMED_CLASS}`
  return `${unzoomed} .xterm-rows span, ${unzoomed} .orca-mobile-predictive-echo-layer > span { font-size: var(--orca-unzoomed-font-size); line-height: var(--orca-unzoomed-line-height); zoom: var(--orca-unzoomed-zoom); }`
}

// CSS zoom also scales a box's own px geometry, so boxes that take the text zoom divide it back out to stay on the cell grid.
export function unzoomedBoxPx(px: number) {
  return `calc(${px}px / var(--orca-unzoomed-zoom, 1))`
}

export function pageTextZoom(document: Document) {
  const probe = document.createElement('span')
  document.body.appendChild(probe)
  const zoom = frameTextZoom(probe)
  probe.remove()
  return zoom
}

// xterm repaints every row after a font or cell change, so a render is where a new size first shows.
export function unzoomTerminalText<T extends UnzoomableTerminal>(term: T, textZoom: number): T {
  if (textZoom === 1 || !term.onRender) {
    return term
  }
  let fontPx = 0
  let cellHeightPx = 0
  term.onRender(() => {
    const element = term.element
    const height = term._core?._renderService?.dimensions?.css.cell.height ?? 0
    const font = term.options.fontSize
    if (!element || !(height > 0) || (font === fontPx && height === cellHeightPx)) {
      return
    }
    fontPx = font
    cellHeightPx = height
    const unzoom = terminalTextUnzoom(font, height, textZoom)
    element.style.setProperty('--orca-unzoomed-font-size', `${unzoom.fontSize}px`)
    element.style.setProperty('--orca-unzoomed-line-height', `${unzoom.lineHeight}px`)
    element.style.setProperty('--orca-unzoomed-zoom', String(unzoom.zoom))
    element.classList.add(UNZOOMED_CLASS)
  })
  return term
}
