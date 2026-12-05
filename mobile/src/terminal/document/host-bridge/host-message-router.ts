import { suspendSurfaceTouchGestures } from '../surface-input/surface-interaction-lifecycle'
import type { TerminalDocumentScope } from '../document-scope'
import { applyFitScale } from '../viewport/fit-scale'
import { notify } from './host-notify'
import { emitKeyboardAvoidanceMetrics } from '../viewport/keyboard-avoidance-metrics'
import { emitModesIfChanged } from '../engine/mode-mirroring'
import { reflow } from '../viewport/reflow'
import { resumeTerminalDataReplyAuthority } from '../engine/query-reply'
import { applyChromeColors, repositionOverlay } from '../selection/selection-overlay'
import { cancelSelect } from '../selection/selection-mode'
import { resetEvictionCounter } from '../selection/selection-state-and-eviction'
import { applyTerminalTheme } from '../engine/terminal-theme'
import { applyTerminalHostSettings } from '../engine/terminal-host-settings'
import { init, resize, write } from '../engine/terminal-init'
import { applyTerminalFontStyle, applyTextScale } from '../viewport/text-scaling'
import { afterQueuedWrites, resetWriteQueue } from '../engine/write-queue'
import { clearTerminalFind, findInTerminal } from '../engine/terminal-find'

export type TerminalHostMessage = {
  active?: boolean
  id?: number
  type?: string
  cols?: number
  rows?: number
  initialData?: unknown
  terminalTheme?: Parameters<typeof applyTerminalTheme>[1]
  fontScale?: number
  fontStyle?: unknown
  // Native hosts only: the picked bundled face, which a WebView without an asset server cannot fetch.
  fontFaceCss?: unknown
  preserveScroll?: boolean
  scrollbackRows?: unknown
  wordSeparator?: unknown
  oscLinks?: unknown
  kittyKeyboardFlags?: unknown
  data?: string
  onParsed?: () => void
  ackId?: number
  frame?: { width: number; height: number } | null
  chrome?: unknown
  query?: unknown
  direction?: unknown
  incremental?: unknown
  search?: unknown
}

function hostFrameOf(msg: TerminalHostMessage) {
  const frame = msg.frame
  return frame && frame.width > 0 && frame.height > 0
    ? { width: frame.width, height: frame.height }
    : null
}

function holdHostFrame(scope: TerminalDocumentScope, msg: TerminalHostMessage) {
  scope.hostFrame = hostFrameOf(msg) ?? scope.hostFrame
}

export function handleMsg(scope: TerminalDocumentScope, msg: TerminalHostMessage) {
  if (typeof msg.id === 'number') {
    // oxlint-disable-next-line unicorn/prefer-includes -- the document's text is pinned token for token; rewriting this changes the native program
    if (scope.handledMessageIds.indexOf(msg.id) !== -1) {
      return
    }
    scope.handledMessageIds.push(msg.id)
    if (scope.handledMessageIds.length > 256) {
      scope.handledMessageIds.shift()
    }
  }
  if (msg.type === 'ping') {
    notify(scope, { type: 'pong', pingId: msg.id })
  } else if (msg.type === 'init') {
    holdHostFrame(scope, msg)
    applyTerminalHostSettings(scope, msg.scrollbackRows, msg.wordSeparator)
    init(
      scope,
      msg.cols!,
      msg.rows!,
      msg.initialData,
      msg.terminalTheme,
      msg.fontScale,
      msg.preserveScroll!,
      msg.oscLinks,
      msg.kittyKeyboardFlags,
      msg.fontStyle,
      msg.fontFaceCss
    )
  } else if (msg.type === 'set-font-scale') {
    // Ignore the host echo of a pinch value so it cannot reset post-pinch state.
    if (
      typeof msg.fontScale === 'number' &&
      msg.fontScale > 0 &&
      msg.fontScale !== scope.currentTextScale
    ) {
      scope.userScale = 1
      scope.panX = 0
      scope.panY = 0
      applyTextScale(scope, msg.fontScale)
    }
  } else if (msg.type === 'set-font-style') {
    applyTerminalFontStyle(scope, msg.fontStyle, msg.fontFaceCss)
  } else if (msg.type === 'resize') {
    holdHostFrame(scope, msg)
    resize(scope, msg.cols!, msg.rows!)
  } else if (msg.type === 'reflow') {
    holdHostFrame(scope, msg)
    reflow(scope, msg.cols!, msg.rows!)
  } else if (msg.type === 'write') {
    write(scope, msg.data!)
    if (msg.onParsed) {
      afterQueuedWrites(scope, msg.onParsed)
    } else if (typeof msg.ackId === 'number') {
      const ackId = msg.ackId
      afterQueuedWrites(scope, function () {
        notify(scope, { type: 'write-parsed', ackId })
      })
    }
  } else if (msg.type === 'scroll-to-bottom') {
    scope.pendingReplayScrollAnchorRows = 0
    suspendSurfaceTouchGestures(scope)
    scope.committedTerm?.scrollToBottom()
    if (scope.term !== scope.committedTerm) {
      scope.term?.scrollToBottom()
    }
  } else if (msg.type === 'clear') {
    scope.pendingReplayScrollAnchorRows = null
    scope.terminalGeneration++
    resetWriteQueue(scope)
    resumeTerminalDataReplyAuthority(scope)
    scope.statusDotPendingSelector = false
    scope.afterDrainCallbacks = []
    scope.writesDraining = false
    scope.mouseEncodingKnown = false
    scope.mouseModeScanTail = ''
    scope.trackedMouseTrackingMode = 'none'
    scope.sgrMouseMode = false
    scope.sgrMousePixelsMode = false
    scope.initialOscLinks = []
    scope.initialOscLinkRowOffset = 0
    scope.initialOscLinkEvictionReady = false
    if (scope.term) {
      scope.term.clear()
      scope.term.reset()
    }
    emitModesIfChanged(scope)
    emitKeyboardAvoidanceMetrics(scope)
    resetEvictionCounter(scope)
    if (scope.selMode === 'select') {
      notify(scope, { type: 'selection-evicted' })
      cancelSelect(scope)
    }
  } else if (msg.type === 'reset-zoom') {
    applyFitScale(scope, 'reset-zoom-msg')
  } else if (msg.type === 'set-interaction-active') {
    if (typeof msg.active === 'boolean') {
      scope.interactionActive = msg.active
      if (!msg.active) {
        suspendSurfaceTouchGestures(scope)
      }
    }
  } else if (msg.type === 'set-theme') {
    applyTerminalTheme(scope, msg.terminalTheme)
  } else if (msg.type === 'set-chrome') {
    applyChromeColors(scope, msg.chrome)
  } else if (msg.type === 'set-host-settings') {
    applyTerminalHostSettings(scope, msg.scrollbackRows, msg.wordSeparator)
  } else if (msg.type === 'find') {
    findInTerminal(
      scope,
      typeof msg.query === 'string' ? msg.query : '',
      msg.direction === 'previous' ? 'previous' : 'next',
      msg.incremental === true,
      typeof msg.search === 'number' ? msg.search : 0
    )
  } else if (msg.type === 'clear-find') {
    clearTerminalFind(scope, typeof msg.search === 'number' ? msg.search : 0)
  } else if (msg.type === 'cancel-select') {
    if (scope.selMode === 'select') {
      cancelSelect(scope)
    }
  } else if (msg.type === 'do-select-all') {
    if (scope.term) {
      try {
        scope.term.selectAll()
        const b = scope.term.buffer.active
        if (scope.selMode !== 'select') {
          scope.selMode = 'select'
          scope.selectionOverlay!.classList.add('active')
          notify(scope, { type: 'set-select-mode', enabled: true })
        }
        scope.sel = {
          anchor: { col: 0, row: 0 },
          focus: { col: scope.term.cols - 1, row: b.length - 1 },
          activeHandle: null
        }
        repositionOverlay(scope)
      } catch {}
    }
  }
}
