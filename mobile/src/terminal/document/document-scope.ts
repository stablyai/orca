import { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { TerminalLaidOutCellBox } from '../viewport/terminal-cell-box'
import {
  DEFAULT_TERMINAL_FONT_STYLE,
  type TerminalFontStyle
} from '../preferences/terminal-font-style'
import { DEFAULT_TERMINAL_THEME } from '../terminal-webview-html/theme'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '#shared/terminal/input/terminal-word-separator'
import {
  createEngineTerminal,
  createEngineUnicode11Addon,
  createEngineWebglAddon,
  installWindowErrorReporter,
  installWindowHostTransport,
  paintWindowDocumentBackground,
  postToReactNativeWebView,
  windowCapturedEngineErrors,
  windowHasEngine,
  windowStart,
  observeWindowViewport,
  windowViewportRect,
  type TerminalDocumentHost,
  type TerminalDocumentHostSeams
} from './document-host-seams'
import type {
  TerminalDocumentDisposable,
  TerminalDocumentTerminal,
  TerminalDocumentTheme,
  TerminalDocumentWebglAddon
} from './document-terminal-shape'
import type { TerminalScrollAnchor } from './viewport/scroll-anchor'
import type { TerminalMouseGesture } from './surface-input/mouse-click-drag'
import type { TerminalTouchState } from './surface-input/surface-touch-gestures'
import type { TerminalTouchDispatch } from './surface-input/tap-dispatch'
import type { TerminalDocumentThemeMessage } from './engine/terminal-theme'

// Keep cross-module mutable state per document; module-private state stays local to its factory-emitted module.

export type ReplayScrollbackChange = { offset: number; rows: number }

type TerminalDocumentState = {
  term: TerminalDocumentTerminal | null
  // Pan is measured in viewport pixels.
  panX: number
  panY: number
  // Where panY keeps the newest rows of a desktop grid in view.
  newestPanY: number
  // A finger moved the rows away from there.
  panMoved: boolean
  terminalGeneration: number
  termObserverDisposables: TerminalDocumentDisposable[]
  initRows: number
  webglAddon: TerminalDocumentWebglAddon | null
  webglRecoveryTimer: ReturnType<typeof setTimeout> | null
  terminalThemeInput: TerminalDocumentThemeMessage
  // Carry sub-line wheel travel between events; touch scroll resets it.
  wheelAccumDeltaY: number
  defaultTheme: TerminalDocumentTheme
  terminalTheme: TerminalDocumentTheme
  terminalMinimumContrastRatio: number
  // The desktop's Scrollback Rows and Word Separator settings, as the host reported them.
  scrollbackRows: number
  wordSeparator: string
  lastEmittedModes: TerminalDocumentModes
  everReady: boolean
  // Encoding is proven by 1006/1016, RIS or live tracking enable, never guessed from replay.
  mouseEncodingKnown: boolean
  // Retain a chunk tail because DECSET can span writes.
  mouseModeScanTail: string
  trackedMouseTrackingMode: string
  sgrMouseMode: boolean
  sgrMousePixelsMode: boolean
  keyboardModes: TerminalKittyKeyboardModeTracker
  scrollIndicatorHideTimer: ReturnType<typeof setTimeout> | null
  // Last scrolled-up state sent to native (null: none yet, so a reloaded document always reports one).
  reportedScrolledUp: boolean | null
  handledMessageIds: number[]
  currentTextScale: number
  // The family xterm draws with; a bundled font joins it only once loaded, so cells are never measured on a fallback.
  terminalFontFamily: string
  terminalFontStyle: TerminalFontStyle
  // Settles once the picked bundled face is drawn with; the first fit waits for it.
  terminalFontLoad: Promise<void> | null
  firstDataPending: boolean
  reportedCellBox: TerminalLaidOutCellBox | null
  activeAltScreenSnapshot: boolean
  currentScale: number
  userScale: number
  // Remember incomplete selectors across queued chunks.
  statusDotPendingSelector: boolean
  writeQueue: TerminalWriteQueueEntry[]
  writeQueueHead: number
  writesDraining: boolean
  linkReplay?: {
    pending: Set<() => void>
    submitted: number
    limits: ReplayScrollbackChange[]
  }
  afterDrainCallbacks: (() => void)[]
  // The latest init's, called once its screen is the one drawn.
  onInitShown?: () => void
  ready: boolean
  smoothScrollOffsetY: number
  pendingNormalScrollDeltaY: number
  normalScrollFrameId: number | null
  selMenu: HTMLElement | null
  btnCopy: HTMLElement | null
  btnSelAll: HTMLElement | null
  edgeScrollTimer: ReturnType<typeof setInterval> | null
  edgeScrollDir: number
  edgeScrollClientX: number
  edgeScrollClientY: number
  selectionOverlay: HTMLElement | null
  handleStart: HTMLElement | null
  handleEnd: HTMLElement | null
  selMode: string
  sel: TerminalDocumentSelection | null
  longPressTimer: ReturnType<typeof setTimeout> | null
  longPressOrigin: TerminalDocumentTouchOrigin | null
  interactionActive: boolean
  tapCandidate: TerminalDocumentTapCandidate | null
  pendingTap: {
    x: number
    y: number
    timer: ReturnType<typeof setTimeout>
    fire: (() => void) | undefined
  } | null
  bottomRowBackdrop: string
  container: HTMLElement | null
  surface: HTMLElement | null
  pendingTerm: TerminalDocumentTerminal | null
  // The anchor the pending replay will restore; null for the newest rows.
  pendingReplayScrollAnchor: TerminalScrollAnchor | null
  committedTerm: TerminalDocumentTerminal | null
  provisionalTerm: TerminalDocumentTerminal | null
  committedSurface: HTMLElement | null
  pendingSurface: HTMLElement | null
  scrollIndicator: HTMLElement | null
  scrollThumb: HTMLElement | null
  terminalDataRepliesEnabled: boolean
  rewrappingRows: boolean
  nonFatalErrorNotifies: number
  uninstallErrorReporter: (() => void) | null
  uninstallHostTransport: (() => void) | null
  cancelFontReadiness: (() => void) | null
  removeViewportRefit: (() => void) | null
  removeTapDispatch: (() => void) | null
  removeWebglRecovery: (() => void) | null
  fitRetryToken: number
  hostFrame: { width: number; height: number } | null
  fitPending: string | null
  // Runs while resized text waits, at full size, for the host's new grid.
  resizeHoldTimer: ReturnType<typeof setTimeout> | null
  mouseGesture: TerminalMouseGesture | null
  touchDispatch: TerminalTouchDispatch
  touchGesture: TerminalTouchState
  scheduledFrames: number[]
  framesStopped: boolean
}

export type TerminalDocumentScope = TerminalDocumentState & TerminalDocumentHostSeams

export type TerminalDocumentSelection = {
  anchor: { row: number; col: number }
  focus: { row: number; col: number }
  activeHandle: string | null
  // Absent for Select all, whose range xterm keeps growing as output arrives.
  appliedColumns?: { start: number; end: number }
}

type TerminalDocumentTouchOrigin = { x: number; y: number; identifier: number }

type TerminalDocumentTapCandidate = TerminalDocumentTouchOrigin & {
  t: number
  firstTap?: { x: number; y: number; fire: (() => void) | undefined }
  dismissOnly?: boolean
}

export type TerminalDocumentModes = {
  bracketedPasteMode: boolean
  altScreen: boolean
  mouseTrackingMode: string
  sgrMouseMode: boolean
  sgrMousePixelsMode: boolean
  applicationCursorKeysMode: boolean
  kittyKeyboardFlags: number
  modifyOtherKeys: number
}

type TerminalWriteQueueEntry = string | (() => void) | undefined

// Each document needs fresh state so remounts cannot inherit prior terminal state.

function createTerminalDocumentState(): TerminalDocumentState {
  return {
    term: null,
    panX: 0,
    panY: 0,
    newestPanY: 0,
    panMoved: false,
    terminalGeneration: 0,
    termObserverDisposables: [],
    initRows: 24,
    webglAddon: null,
    webglRecoveryTimer: null,
    terminalThemeInput: null,
    defaultTheme: DEFAULT_TERMINAL_THEME,
    terminalTheme: DEFAULT_TERMINAL_THEME,
    terminalMinimumContrastRatio: 3,
    scrollbackRows: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
    wordSeparator: TERMINAL_DEFAULT_WORD_SEPARATOR,
    lastEmittedModes: {
      bracketedPasteMode: false,
      altScreen: false,
      mouseTrackingMode: 'none',
      sgrMouseMode: false,
      sgrMousePixelsMode: false,
      applicationCursorKeysMode: false,
      kittyKeyboardFlags: 0,
      modifyOtherKeys: 0
    },
    everReady: false,
    mouseEncodingKnown: false,
    mouseModeScanTail: '',
    trackedMouseTrackingMode: 'none',
    sgrMouseMode: false,
    sgrMousePixelsMode: false,
    keyboardModes: new TerminalKittyKeyboardModeTracker(),
    scrollIndicatorHideTimer: null,
    reportedScrolledUp: null,
    handledMessageIds: [],
    currentTextScale: 1,
    terminalFontFamily: '',
    terminalFontStyle: DEFAULT_TERMINAL_FONT_STYLE,
    terminalFontLoad: null,
    firstDataPending: false,
    reportedCellBox: null,
    activeAltScreenSnapshot: false,
    currentScale: 1,
    userScale: 1,
    statusDotPendingSelector: false,
    writeQueue: [],
    writeQueueHead: 0,
    writesDraining: false,
    afterDrainCallbacks: [],
    ready: false,
    smoothScrollOffsetY: 0,
    pendingNormalScrollDeltaY: 0,
    normalScrollFrameId: null,
    selMenu: null,
    btnCopy: null,
    btnSelAll: null,
    edgeScrollTimer: null,
    edgeScrollDir: 0,
    edgeScrollClientX: 0,
    edgeScrollClientY: 0,
    selectionOverlay: null,
    handleStart: null,
    handleEnd: null,
    selMode: 'navigate',
    sel: null,
    longPressTimer: null,
    longPressOrigin: null,
    interactionActive: true,
    tapCandidate: null,
    pendingTap: null,
    wheelAccumDeltaY: 0,
    bottomRowBackdrop: '',
    container: null,
    surface: null,
    pendingTerm: null,
    pendingReplayScrollAnchor: null,
    committedTerm: null,
    provisionalTerm: null,
    committedSurface: null,
    pendingSurface: null,
    scrollIndicator: null,
    scrollThumb: null,
    terminalDataRepliesEnabled: false,
    rewrappingRows: false,
    nonFatalErrorNotifies: 0,
    uninstallErrorReporter: null,
    uninstallHostTransport: null,
    cancelFontReadiness: null,
    removeViewportRefit: null,
    removeTapDispatch: null,
    removeWebglRecovery: null,
    fitRetryToken: 0,
    hostFrame: null,
    fitPending: null,
    resizeHoldTimer: null,
    mouseGesture: null,
    touchDispatch: {
      mode: 'idle',
      touchId: null,
      touchIds: null,
      handleGrab: null
    },
    scheduledFrames: [],
    framesStopped: false,
    touchGesture: {
      active: false,
      lastX: 0,
      lastY: 0,
      lastTime: 0,
      velY: 0,
      accumDelta: 0,
      momentumId: null,
      isPinching: false,
      pinchDist: 0,
      pinchScale: 0,
      pinchSurfX: 0,
      pinchSurfY: 0,
      startX: 0,
      startY: 0,
      startAt: 0,
      swipe: 'terminal',
      keepTouchId: null
    }
  }
}

function createTerminalDocumentHostSeams(): TerminalDocumentHostSeams {
  return {
    postToHost: postToReactNativeWebView,
    createTerminal: createEngineTerminal,
    createUnicode11Addon: createEngineUnicode11Addon,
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

export function createTerminalDocumentScope(
  host: TerminalDocumentHost = {}
): TerminalDocumentScope {
  const named = Object.fromEntries(Object.entries(host).filter(([, hook]) => hook !== undefined))
  return { ...createTerminalDocumentState(), ...createTerminalDocumentHostSeams(), ...named }
}
