import {
  DEFAULT_TERMINAL_FONT_STYLE,
  readTerminalFontStyle,
  type TerminalFontStyle
} from '../preferences/terminal-font-style'
import type {
  TerminalDocumentSearchAddon,
  TerminalDocumentTerminal,
  TerminalDocumentWebglAddon
} from './document-terminal-shape'

// Keep native window reads at call time; embedded pages replace the seams with mount-owned transport, engine and root.

export type TerminalEngineError = string | null | undefined | { message?: unknown }

type TerminalDocumentViewportRect = {
  left: number
  top: number
  width: number
  height: number
  // How much an ancestor's transform shrinks the box on screen; absent means not at all.
  scale?: number
  // Hidden hosts retain their last measured box; fitting waits until shown.
  hidden?: boolean
}

export type TerminalViewportChange = 'resized' | 'shown'

type TerminalDocumentErrorReporter = (
  message: string | (Event & { message?: unknown }),
  source?: string,
  line?: number,
  column?: number,
  error?: TerminalEngineError
) => void

export type TerminalDocumentHostFrame = string | Record<string, unknown> | undefined

export type TerminalDocumentStart = {
  textScale: number
  fontStyle?: TerminalFontStyle
  shown: boolean
}

export type TerminalDocumentHostSeams = {
  postToHost: (message: Record<string, unknown>) => void
  createTerminal: (options: Record<string, unknown>) => TerminalDocumentTerminal
  createUnicode11Addon: () => TerminalDocumentWebglAddon | null
  createSearchAddon: () => TerminalDocumentSearchAddon | null
  createWebglAddon: () => TerminalDocumentWebglAddon | null
  installErrorReporter: (report: TerminalDocumentErrorReporter) => () => void
  capturedEngineErrors: () => string[]
  paintDocumentBackground: (background: string) => void
  installHostTransport: (receive: (frame: TerminalDocumentHostFrame) => void) => () => void
  hasEngine: () => boolean
  // Seed scale before ready; only shown documents build engines, respecting the browser’s limited WebGL contexts.
  start: () => TerminalDocumentStart
  viewportRect: () => TerminalDocumentViewportRect
  observeViewport: (onChange: (change: TerminalViewportChange) => void) => () => void
  // The page can open its tabs sidebar from a leftward swipe the terminal hands it; a native WebView has no page to hand to.
  handsSwipesToPage: boolean
  // Scope element reads to each mount so overlapping route transitions cannot bind both terminals to the first host.
  // Null resolves document at call time for native WebViews instead of capturing it during scope construction.
  root: ParentNode | null
}

// Filter absent and present-undefined overrides so each host retains defaults for seams it does not replace.
export type TerminalDocumentHost = Partial<TerminalDocumentHostSeams>

export type TerminalDocument = {
  send: (message: Record<string, unknown>) => void
  // The terminal on screen; a replacement still loading behind it is not it yet.
  shownTerminal: () => TerminalDocumentTerminal | null
  stop: () => void
}

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (message: string) => void }
    Unicode11Addon?: { Unicode11Addon: new () => TerminalDocumentWebglAddon }
    SearchAddon?: { SearchAddon?: new () => TerminalDocumentSearchAddon }
    WebglAddon?: { WebglAddon?: new () => TerminalDocumentWebglAddon }
    Terminal?: unknown
    // Native shell capture starts before engine loading, so it can report failures that precede document startup.
    __engineErrors?: string[]
    __orcaTerminalTextScale?: unknown
    __orcaTerminalFontStyle?: unknown
    __orcaTerminalShown?: unknown
    __orcaTerminalWebgl?: unknown
  }
  const Terminal: new (options: Record<string, unknown>) => TerminalDocumentTerminal
}

export function postToReactNativeWebView(message: Record<string, unknown>) {
  if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage(JSON.stringify(message))
  }
}

export function createEngineTerminal(options: Record<string, unknown>) {
  return new Terminal(options)
}

export function createEngineUnicode11Addon() {
  return window.Unicode11Addon && window.Unicode11Addon.Unicode11Addon
    ? new window.Unicode11Addon.Unicode11Addon()
    : null
}

// Android WebView's WebGL2 atlas clips glyph rows and inflates RSS; keep iOS WKWebView and desktop on WebGL.
export function shouldSkipWebglRenderer() {
  if (typeof window !== 'undefined' && typeof window.__orcaTerminalWebgl === 'boolean') {
    return !window.__orcaTerminalWebgl
  }
  if (typeof navigator !== 'object' || typeof navigator.userAgent !== 'string') {
    return false
  }
  if (!/\bAndroid\b/i.test(navigator.userAgent)) {
    return false
  }
  return (
    /\bwv\b/i.test(navigator.userAgent) ||
    (typeof window !== 'undefined' && window.ReactNativeWebView !== undefined)
  )
}

export function createEngineSearchAddon() {
  return window.SearchAddon && window.SearchAddon.SearchAddon
    ? new window.SearchAddon.SearchAddon()
    : null
}

export function createEngineWebglAddon() {
  if (shouldSkipWebglRenderer()) {
    return null
  }
  return window.WebglAddon && window.WebglAddon.WebglAddon
    ? new window.WebglAddon.WebglAddon()
    : null
}

// Only native WebViews own html/body; embedded pages must paint their host without recoloring the app.
export function paintWindowDocumentBackground(background: string) {
  document.documentElement.style.background = background
  document.body.style.background = background
}

// Native documents own window.onerror; embedded mounts supply a removable listener instead.
export function installWindowErrorReporter(report: TerminalDocumentErrorReporter) {
  window.onerror = report
  return function () {
    window.onerror = null
  }
}

// Native frames arrive on window and Android document events; embedded transport must not consume the shell bridge’s messages.
export function installWindowHostTransport(receive: (frame: TerminalDocumentHostFrame) => void) {
  const listener = (event: Event & { data?: TerminalDocumentHostFrame }) => {
    receive(event.data)
  }
  window.addEventListener('message', listener)
  document.addEventListener('message', listener)
  return function () {
    window.removeEventListener('message', listener)
    document.removeEventListener('message', listener)
  }
}

export function windowCapturedEngineErrors() {
  window.__engineErrors = window.__engineErrors ?? []
  return window.__engineErrors
}

// Native script loading may leave Terminal absent; embedded imports resolve before document construction.
export function windowHasEngine() {
  return window.Terminal !== undefined
}

export function windowStart(): TerminalDocumentStart {
  const scale = window.__orcaTerminalTextScale
  return {
    textScale: typeof scale === 'number' && scale > 0 ? scale : 1,
    fontStyle: readTerminalFontStyle(window.__orcaTerminalFontStyle, DEFAULT_TERMINAL_FONT_STYLE),
    shown: window.__orcaTerminalShown !== false
  }
}

// The WebView window is its frame; embedded pages must measure the smaller terminal host.
export function windowViewportRect(): TerminalDocumentViewportRect {
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
}

export function observeWindowViewport(onChange: (change: TerminalViewportChange) => void) {
  const listener = () => onChange('resized')
  window.addEventListener('resize', listener)
  return function () {
    window.removeEventListener('resize', listener)
  }
}

// Use root-scoped querySelector for element hosts; document-wide ids collide during route transitions.
export function elementInRoot(root: ParentNode | null, id: string) {
  const within = root === null ? document : root
  return within.querySelector<HTMLElement>(`#${id}`)
}

export type TerminalDocumentTargetContainer = { contains(other: EventTarget | null): boolean }

// Document-level events reach every mount; filter at handler entry so another terminal’s pinch cannot alter this selection.
export function eventTargetInRoot(
  root: TerminalDocumentTargetContainer | null,
  target: EventTarget | null
) {
  if (root === null) {
    return true
  }
  return target !== null && root.contains(target)
}

// Page-wide touches include other terminals; filter before counting fingers or detecting the last release.
// Native root-null returns the original list to avoid frame-rate allocations.
export function touchesInRoot(
  root: TerminalDocumentTargetContainer | null,
  touches: ArrayLike<Touch>
): ArrayLike<Touch> {
  if (root === null) {
    return touches
  }
  const mine: Touch[] = []
  for (let i = 0; i < touches.length; i++) {
    if (eventTargetInRoot(root, touches[i].target)) {
      mine.push(touches[i])
    }
  }
  return mine
}

// The real window's seams; a test or embedding host overrides any of them.
export function createWindowDocumentHostSeams(): TerminalDocumentHostSeams {
  return {
    postToHost: postToReactNativeWebView,
    createTerminal: createEngineTerminal,
    createUnicode11Addon: createEngineUnicode11Addon,
    createSearchAddon: createEngineSearchAddon,
    createWebglAddon: createEngineWebglAddon,
    installErrorReporter: installWindowErrorReporter,
    capturedEngineErrors: windowCapturedEngineErrors,
    paintDocumentBackground: paintWindowDocumentBackground,
    installHostTransport: installWindowHostTransport,
    hasEngine: windowHasEngine,
    start: windowStart,
    viewportRect: windowViewportRect,
    observeViewport: observeWindowViewport,
    handsSwipesToPage: false,
    root: null
  }
}
