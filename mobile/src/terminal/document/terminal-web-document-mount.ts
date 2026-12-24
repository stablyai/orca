import { ImageAddon } from '@xterm/addon-image'
import { buildInlineImageAddonOptions } from '../../../../src/shared/terminal/images/terminal-inline-image-options'
import { Terminal } from '@xterm/xterm'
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
import jetBrainsMonoLatinUrl from '../../../assets/fonts/JetBrainsMono-Latin.woff2'
import jetBrainsMonoLatinExtUrl from '../../../assets/fonts/JetBrainsMono-LatinExt.woff2'
import firaCodeLatinUrl from '../../../assets/fonts/FiraCode-Latin.woff2'
import firaCodeLatinExtUrl from '../../../assets/fonts/FiraCode-LatinExt.woff2'
import geistMonoLatinUrl from '../../../assets/fonts/GeistMono-Latin.woff2'
import geistMonoLatinExtUrl from '../../../assets/fonts/GeistMono-LatinExt.woff2'
import { terminalBundledFontCss, terminalNerdFontCss } from '../fonts/terminal-font-face-css.mjs'
import { createTerminalDocument } from './create-terminal-document'
import { pageTextZoom, unzoomTerminalText, unzoomedTerminalTextStyle } from './terminal-text-unzoom'
import type { TerminalWebViewCommand } from '../webview/terminal-webview-messages'
import { errorMessage } from '../../../../src/shared/errors/error-message'

// Mount the native document factory with page-owned seams and fresh scope so overlapping terminals cannot share state.

export type TerminalWebDocument = {
  send: (command: TerminalWebViewCommand & { id: number }) => void
  notifyViewport: () => void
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
  style.textContent = `${terminalNerdFontCss(terminalNerdFontUrl)}\n${TERMINAL_SYMBOLS_FONT_CSS}\n${bundledFontCss()}\n${engine}\n${elements}\n${hostFrameStyle(prefix)}\n${unzoomedTerminalTextStyle(prefix)}`
  document.head.appendChild(style)
}

// Browsers fetch a face only once text uses it, so the unpicked fonts cost nothing.
function bundledFontCss() {
  return [
    terminalBundledFontCss('jetbrains-mono', {
      latin: jetBrainsMonoLatinUrl,
      latinExt: jetBrainsMonoLatinExtUrl
    }),
    terminalBundledFontCss('fira-code', { latin: firaCodeLatinUrl, latinExt: firaCodeLatinExtUrl }),
    terminalBundledFontCss('geist-mono', {
      latin: geistMonoLatinUrl,
      latinExt: geistMonoLatinExtUrl
    })
  ].join('\n')
}

// Use the terminal host as overlay containing block; fixed positioning would include the app header.
function hostFrameStyle(prefix: string) {
  return `${prefix} { position: relative; }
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
    dispose: () => {
      unsubscribeLanguage()
      started.stop()
      host.innerHTML = ''
      host.classList.remove(HOST_CLASS)
    }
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

// Keep the last real box across display:none; showing the same size is visibility, not resize. Use client rects over rounded RN offsets.
function pageViewport(host: HTMLElement) {
  // RN layout may precede mount; seed from the current host box.
  const seed = host.getBoundingClientRect()
  let laidOut = { width: seed.width, height: seed.height }
  let onChange: ((change: TerminalViewportChange) => void) | null = null
  return {
    rect: () => {
      const box = host.getBoundingClientRect()
      const hidden = box.width <= 0
      const size = hidden ? laidOut : box
      return { left: box.left, top: box.top, width: size.width, height: size.height, hidden }
    },
    observe: (change: (change: TerminalViewportChange) => void) => {
      onChange = change
      return () => {
        onChange = null
      }
    },
    notify: () => {
      const { width, height } = host.getBoundingClientRect()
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
      return unzoomTerminalText(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is xterm's own, except that `getCell` takes back the cell xterm allocated and the document declares only the members it reads on one.
        new Terminal(options) as unknown as TerminalDocumentTerminal,
        pageTextZoom(host.ownerDocument)
      )
    },
    createImageAddon: () =>
      new ImageAddon({
        ...buildInlineImageAddonOptions(),
        // Half of desktop's, as iOS kills a heavy page; also refuses Kitty placeholder images over 4 MP.
        storageLimit: 16,
        sixelSupport: false
      }),
    createUnicode11Addon: () => new Unicode11Addon(),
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
