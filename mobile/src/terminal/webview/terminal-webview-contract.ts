import type { TerminalFontStyle } from '../preferences/terminal-font-style'
import type { ParsedFileLinkLocation } from '../../../../src/shared/file-links/file-link-location'
import type { RuntimeMobileTerminalTheme } from '../../../../src/shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { TerminalOscLinkRange } from '../../../../src/shared/terminal/links/terminal-osc-link-ranges'
import type { StyleProp, ViewStyle } from 'react-native'
import type { TerminalFileTapFallback } from '../document/surface-input/surface-tap'
import type { TerminalCellBox } from '../viewport/terminal-cell-box'
import type { TerminalFitDimensions } from '../viewport/terminal-grid-fit'
import type {
  TerminalFindDirection,
  TerminalFrame,
  TerminalHostSettings
} from './terminal-webview-messages'

export type { TerminalFileTapFallback }

type TerminalMouseTrackingMode = 'none' | 'x10' | 'vt200' | 'drag' | 'any'

export type TerminalModes = {
  bracketedPasteMode: boolean
  altScreen: boolean
  mouseTrackingMode: TerminalMouseTrackingMode
  sgrMouseMode: boolean
  sgrMousePixelsMode: boolean
  applicationCursorKeysMode: boolean
  kittyKeyboardFlags: number
  modifyOtherKeys: number
}

export type TerminalKeyboardAvoidanceMetrics = {
  cursorY: number
  contentBottomRow: number
  rows: number
  altScreen: boolean
  // Drawn CSS row pitch includes fit scale; older/unmeasured documents omit it.
  rowPitch?: number
}

export function sameTerminalKeyboardAvoidanceMetrics(
  a: TerminalKeyboardAvoidanceMetrics,
  b: TerminalKeyboardAvoidanceMetrics
): boolean {
  return (
    a.cursorY === b.cursorY &&
    a.contentBottomRow === b.contentBottomRow &&
    a.rows === b.rows &&
    a.altScreen === b.altScreen &&
    a.rowPitch === b.rowPitch
  )
}

export function parseTerminalKeyboardAvoidanceMetrics(
  msg: Record<string, unknown>
): TerminalKeyboardAvoidanceMetrics {
  const rows = toNonNegativeInteger(msg.rows)
  const maxRow = Math.max(0, rows - 1)
  const cursorY = Math.min(toNonNegativeInteger(msg.cursorY), maxRow)
  const contentBottomRow =
    msg.contentBottomRow === undefined
      ? cursorY
      : Math.min(toNonNegativeInteger(msg.contentBottomRow), maxRow)
  const metrics = { cursorY, contentBottomRow, rows, altScreen: msg.altScreen === true }
  const rowPitch = msg.rowPitch
  return typeof rowPitch === 'number' && Number.isFinite(rowPitch) && rowPitch > 0
    ? { ...metrics, rowPitch }
    : metrics
}

function toNonNegativeInteger(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

// xterm reports resultIndex -1 when matches exceed its highlight limit.
export type TerminalFindResults = {
  resultIndex: number
  resultCount: number
  /** The search that produced these results, as passed to `find` or `clearFind`. */
  search?: number
}

export type TerminalPointerInput = {
  readonly click: boolean
}

export type TerminalSelectionEvents = {
  onSelectionMode?: (active: boolean) => void
  onSelectionCopy?: (text: string) => void
  onSelectionEvicted?: () => void
  onClipboardWrite?: (text: string) => void
  onModesChanged?: (modes: TerminalModes) => void
  onKeyboardAvoidanceMetrics?: (metrics: TerminalKeyboardAvoidanceMetrics) => void
  onHaptic?: (kind: 'selection' | 'success' | 'error' | 'edge-bump') => void
  onTerminalInput?: (bytes: string, input?: TerminalPointerInput) => void
  onTerminalQueryReply?: (bytes: string) => void
  onTerminalInteraction?: () => void
  onTerminalTap?: () => void
  // Every reading of the tapped text (hard wraps, overlapping detections); like desktop, the longest that exists opens.
  onFileTap?: (
    candidates: readonly ParsedFileLinkLocation[],
    fallback?: TerminalFileTapFallback
  ) => void
  onOpenUrl?: (url: string) => void
  // Persist snapped text-size presets so Settings and other panes follow terminal pinches.
  onTextScaleChange?: (scale: number) => void
  onCellBoxChange?: () => void
  // The reader scrolled back from the newest output, or returned to it.
  onScrolledUpChange?: (scrolledUp: boolean) => void
  onFindResults?: (results: TerminalFindResults) => void
  // Only an in-process document tells: what its agent asks, as `readTerminalQuestion` has it.
  onQuestion?: (asks: string | null | undefined, readable: boolean) => void
}

export type TerminalWebViewProps = {
  style?: StyleProp<ViewStyle>
  terminalTheme?: RuntimeMobileTerminalTheme
  // Absent until the host's settings are read; the document keeps desktop defaults meanwhile.
  hostSettings?: TerminalHostSettings
  // Persistent font-size preset; transient CSS pinch zoom is committed into it on release.
  textScale?: number
  // Font, line spacing and weight; a change keeps the grid and reports a new cell box for native to refit.
  fontStyle?: TerminalFontStyle
  // Only initially shown views build pre-ready engines, limiting WebGL context use.
  shownAtMount?: boolean
  interactionActive?: boolean
  onWebReady?: () => void
  onEngineError?: (message: string) => void
} & TerminalSelectionEvents

export type TerminalInit = {
  cols: number
  rows: number
  initialData?: string
  preserveScroll?: boolean
  oscLinks?: TerminalOscLinkRange[]
  // The host snapshot's proven Kitty keyboard flags, unvalidated.
  kittyFlags?: unknown
  frame: TerminalFrame | null
  // Only an in-process document calls it: once this screen is the one drawn, and never when a newer init took its place.
  onShown?: () => void
}

/** One screen of a terminal, as text a terminal of that size draws again. */
export type TerminalScreenRows = { cols: number; rows: number; data: string }

export type TerminalWebViewHandle = {
  // iOS can preserve the view but lose document state; await liveness before foreground replay.
  prepareForForegroundRecovery: () => void
  write: (data: string) => void
  // Only an in-process document has it: `onParsed` runs once xterm has parsed `data`, or once the write is discarded.
  writeWithParseAck?: (data: string, onParsed: () => void) => void
  // Only an in-process document has it: what the terminal shows now, or null with nothing drawn.
  screenRows?: () => TerminalScreenRows | null
  init: (init: TerminalInit) => void
  resize: (cols: number, rows: number, frame: TerminalFrame | null) => void
  // Rewrap local scrollback after PTY width changes; alternate screens use full repaints instead.
  reflow: (cols: number, rows: number, frame: TerminalFrame | null) => void
  clear: () => void
  scrollToBottom: () => void
  stopScroll: () => void
  fitDimensions: (frame: TerminalFrame) => TerminalFitDimensions | null
  /** The last cell box the document measured, at the text scale it names. */
  measuredCellBox: () => TerminalCellBox | null
  resetZoom: () => void
  cancelSelect: () => void
  doSelectAll: () => void
  // Highlights every match in the scrollback and scrolls to the next one; results arrive via onFindResults.
  find: (
    query: string,
    direction: TerminalFindDirection,
    incremental: boolean,
    search?: number
  ) => void
  clearFind: (search?: number) => void
  notifyPredictiveInput?: (data: string, seq?: number) => void
  notifyPredictiveAck?: (seq: number) => void
  resetPredictiveEcho?: () => void
  // Await the latest init’s ready notification so follow-up fitting uses its post-layout cell box.
  awaitReady: () => Promise<void>
}
