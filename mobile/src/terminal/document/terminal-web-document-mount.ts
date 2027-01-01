import { Terminal } from '@xterm/xterm'
import { SearchAddon } from '@xterm/addon-search'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import type { TerminalDocumentTerminal } from './document-terminal-shape'
import {
  shouldSkipWebglRenderer,
  type TerminalDocumentStart,
  type TerminalViewportChange
} from './document-host-seams'
import { subscribeMobileUiLanguage, translate } from '../../i18n/mobile-i18n'
import {
  localizeTerminalSelectionMenu,
  TERMINAL_DOCUMENT_MARKUP
} from '../terminal-webview-html/document-markup'
import { TERMINAL_DOCUMENT_ELEMENT_STYLE } from '../terminal-webview-html/document-style'
import { scopeStyleToHost } from '../../style-scoping/document-style-scoping'
import {
  TERMINAL_SYMBOLS_FONT_CSS,
  XTERM_ENGINE_CSS
} from './terminal-webview-engine-css.generated'
import terminalNerdFontUrl from '../../../assets/fonts/SymbolsNerdFontMono-Regular.woff2'
import { terminalNerdFontCss } from '../fonts/terminal-font-face-css.mjs'
import { terminalPageFontCss } from '../fonts/terminal-page-font-css'
import { createTerminalDocument } from './create-terminal-document'
import { registerTerminalRedraw } from './terminal-canvas-redraw'
import {
  terminalTextZoom,
  unzoomTerminalText,
  unzoomedTerminalTextStyle
} from './terminal-text-unzoom'
import type { TerminalWebViewCommand } from '../webview/terminal-webview-messages'
import type { TerminalScreenRows } from '../webview/terminal-webview-contract'
import { readTerminalQuestion } from '#shared/terminal/input/terminal-question'
import { errorMessage } from '../../../../src/shared/errors/error-message'

// Mount the native document factory with page-owned seams and fresh scope so overlapping terminals cannot share state.

export type TerminalWebDocument = {
  send: (command: TerminalWebViewCommand & { id: number }) => void
  notifyViewport: () => void
  screenRows: () => TerminalScreenRows | null
  dispose: () => void
}

const STYLE_ELEMENT_ID = 'orca-terminal-document-style'

const HOST_CLASS = 'orca-terminal-document-host'

// Prefix a page-wide sheet once; it matches nothing after the host class is removed.
// Shadow roots would require reparsing the document and xterm sheets inside every mount.
function ensureDocumentStyle() {
  if (document.getElementById(STYLE_ELEMENT_ID)) {
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  const prefix = `.${HOST_CLASS}`
  const engine = scopeStyleToHost(XTERM_ENGINE_CSS, prefix)
  const elements = scopeStyleToHost(TERMINAL_DOCUMENT_ELEMENT_STYLE, prefix)
  style.textContent = `${terminalNerdFontCss(terminalNerdFontUrl)}\n${TERMINAL_SYMBOLS_FONT_CSS}\n${terminalPageFontCss()}\n${engine}\n${elements}\n${hostFrameStyle(prefix)}\n${unzoomedTerminalTextStyle(prefix)}`
  document.head.appendChild(style)
}

// Use the terminal host as overlay containing block; fixed positioning would include the app header.
function hostFrameStyle(prefix: string) {
  return `${prefix} { position: relative; -webkit-text-size-adjust: 100%; }
${prefix} #selection-overlay, ${prefix} #scroll-indicator { position: absolute; }`
}

// Null WebGL addon selects the existing DOM fallback; log it because rendering is slower.
function createPageWebglAddon(onFallback: (reason: string) => void) {
  if (shouldSkipWebglRenderer()) {
    return null
  }
  try {
    return new WebglAddon()
  } catch (error) {
    onFallback(errorMessage(error))
    return null
  }
}

// Synchronous factory calls guarantee a cleanup handle exists before component disposal can run.
export function mountTerminalWebDocument(
  host: HTMLElement,
  receive: (message: Record<string, unknown>) => void,
  start: TerminalDocumentStart = { textScale: 1, shown: true }
): TerminalWebDocument {
  ensureDocumentStyle()
  host.classList.add(HOST_CLASS)
  host.innerHTML = TERMINAL_DOCUMENT_MARKUP
  const applyLocalizedLabels = () => {
    localizeTerminalSelectionMenu(host)
    const inputLabel = translate('session.terminal.inputLabel', 'Terminal input')
    Terminal.strings.promptLabel = inputLabel
    host
      .querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea')
      ?.setAttribute('aria-label', inputLabel)
  }
  applyLocalizedLabels()
  const viewport = pageViewport(host)
  const started = startDocumentOrGiveTheHostBack(host, receive, start, viewport)
  const unsubscribeLanguage = subscribeMobileUiLanguage(applyLocalizedLabels)

  return {
    send: (command) => {
      started.send(command)
    },
    notifyViewport: viewport.notify,
    screenRows: () => serializeScreen(started.shownTerminal()),
    dispose: () => {
      unsubscribeLanguage()
      started.stop()
      host.innerHTML = ''
      host.classList.remove(HOST_CLASS)
    }
  }
}

const HIDE_CURSOR = '\u001b[?25l'

function questionOnScreen({ buffer: { active }, rows }: TerminalDocumentTerminal) {
  const screen = Array.from(
    { length: rows },
    (_row, at) => active.getLine(active.baseY + at)?.translateToString(true) ?? ''
  )
  const readable = active.viewportY === active.baseY && screen.some((row) => row.trim() !== '')
  return { type: 'question', asks: readTerminalQuestion(screen), readable }
}

/** The rows on screen in their colours, without the modes that would make a repaint of them take input. */
function serializeScreen(term: TerminalDocumentTerminal | null): TerminalScreenRows | null {
  if (!term) {
    return null
  }
  const addon = new SerializeAddon()
  term.loadAddon(addon)
  try {
    const data = addon.serialize({ scrollback: 0, excludeModes: true })
    return data ? { cols: term.cols, rows: term.rows, data: `${data}${HIDE_CURSOR}` } : null
  } catch {
    // Read while its screen closes, so a failure must not stop that.
    return null
  } finally {
    addon.dispose()
  }
}

// Factory failure unwinds document effects; remove this mount’s remaining markup/class when no handle can own them.
function startDocumentOrGiveTheHostBack(
  host: HTMLElement,
  receive: (message: Record<string, unknown>) => void,
  start: TerminalDocumentStart,
  viewport: PageViewport
) {
  try {
    return startPageDocument(host, receive, start, viewport)
  } catch (error) {
    host.innerHTML = ''
    host.classList.remove(HOST_CLASS)
    throw error
  }
}

type PageViewport = ReturnType<typeof pageViewport>

// Keep the last real box across display:none; showing the same size is visibility, not resize.
// The layout size, not the client rect's: that one shrinks with the session card behind the tabs panel.
function pageViewport(host: HTMLElement) {
  // RN layout may precede mount; seed from the current host box.
  let laidOut = { width: host.offsetWidth, height: host.offsetHeight }
  let onChange: ((change: TerminalViewportChange) => void) | null = null
  return {
    rect: () => {
      const box = host.getBoundingClientRect()
      const { offsetWidth: width, offsetHeight: height } = host
      const hidden = width <= 0
      return {
        left: box.left,
        top: box.top,
        ...(hidden ? laidOut : { width, height }),
        // offsetWidth is rounded, so a difference under a pixel is no transform.
        scale: hidden || Math.abs(box.width - width) < 1 ? 1 : box.width / width,
        hidden
      }
    },
    observe: (change: (change: TerminalViewportChange) => void) => {
      onChange = change
      return () => {
        onChange = null
      }
    },
    notify: () => {
      const { offsetWidth: width, offsetHeight: height } = host
      if (width <= 0) {
        return
      }
      if (width === laidOut.width && height === laidOut.height) {
        onChange?.('shown')
        return
      }
      laidOut = { width, height }
      onChange?.('resized')
    }
  }
}

function startPageDocument(
  host: HTMLElement,
  receive: (message: Record<string, unknown>) => void,
  start: TerminalDocumentStart,
  viewport: PageViewport
) {
  // Capture errors per mount; another terminal’s reports and native pre-engine failures do not belong to this document.
  const capturedEngineErrors: string[] = []
  return createTerminalDocument({
    capturedEngineErrors: () => capturedEngineErrors,

    root: host,

    postToHost: receive,

    // Install a removable listener without replacing the app’s window.onerror.
    installErrorReporter: (report) => {
      const errorListener = (event: ErrorEvent) => {
        // Ignore unrelated browser notices without an error object; before ready they would falsely mark this terminal fatal.
        if (!event.error) {
          return
        }
        report(event.message, event.filename, event.lineno, event.colno, event.error)
      }
      window.addEventListener('error', errorListener)
      return () => window.removeEventListener('error', errorListener)
    },

    // Paint the terminal host only; changing html/body would recolor the app after unmount.
    paintDocumentBackground: (background) => {
      host.style.background = background
    },

    // The handle carries page transport; shell message events belong to the app bridge.
    installHostTransport: () => () => {},

    hasEngine: () => true,

    handsSwipesToPage: true,

    start: () => start,

    viewportRect: viewport.rect,

    observeViewport: viewport.observe,

    createTerminal: (options) => {
      Terminal.strings.promptLabel = translate('session.terminal.inputLabel', 'Terminal input')
      const term = unzoomTerminalText(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is xterm's own, except that `getCell` takes back the cell xterm allocated and the document declares only the members it reads on one.
        new Terminal(options) as unknown as TerminalDocumentTerminal,
        terminalTextZoom(host.ownerDocument)
      )
      registerTerminalRedraw(host, term)
      term.onRender?.(() => receive(questionOnScreen(term)))
      return term
    },
    createUnicode11Addon: () => new Unicode11Addon(),
    createSearchAddon: () => new SearchAddon(),
    createWebglAddon: () =>
      createPageWebglAddon((reason) =>
        receive({
          type: 'log',
          tag: '[fit]webgl-unavailable',
          payload: { renderer: 'dom', message: reason }
        })
      )
  })
}
