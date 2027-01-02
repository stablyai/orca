import { suspendSurfaceTouchGestures } from '../surface-input/surface-interaction-lifecycle'
import type { TerminalDocumentScope } from '../document-scope'
import { applyFitScale } from '../viewport/fit-scale'
import { notify } from './host-notify'
import { fitPan, panToNewestRows } from '../viewport/desktop-grid-pan'
import { emitKeyboardAvoidanceMetrics } from '../viewport/keyboard-avoidance-metrics'
import { emitModesIfChanged } from '../engine/mode-mirroring'
import { reflow } from '../viewport/reflow'
import { resumeTerminalDataReplyAuthority } from '../engine/query-reply'
import { applyChromeColors, repositionOverlay } from '../selection/selection-overlay'
import { cancelSelect } from '../selection/selection-mode'
import { applyTerminalTheme } from '../engine/terminal-theme'
import { applyTerminalHostSettings } from '../engine/terminal-host-settings'
import {
  applyDocumentPredictiveEchoSettings,
  handleDocumentPredictiveAck,
  handleDocumentPredictiveInput,
  resetDocumentPredictiveEcho,
  setDocumentPredictiveInitReplaying
} from '../engine/predictive-echo'
import { init, resize, write } from '../engine/terminal-init'
import { applyTerminalFontStyle, applyTextScale } from '../viewport/text-scaling'
import { afterQueuedWrites, enqueueReplayUpdate, resetWriteQueue } from '../engine/write-queue'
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
  onShown?: () => void
  ackId?: number
  frame?: { width: number; height: number } | null
  chrome?: unknown
  query?: unknown
  direction?: unknown
  incremental?: unknown
  search?: unknown
  mode?: unknown
  style?: unknown
  seq?: number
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

// Keep the grid stable while parsing a linked snapshot and any updates queued behind it.
function afterLinkReplay(scope: TerminalDocumentScope, apply: () => void) {
  const pending = scope.linkReplay?.pending
  if (!scope.ready || !pending) {
    apply()
    return
  }
  enqueueReplayUpdate(scope, pending, apply)
  scope.term?._core?._writeBuffer?.flushSyncAttempt?.()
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
    scope.onInitShown = msg.onShown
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
    resetDocumentPredictiveEcho(scope)
    // Ignore the host echo of a pinch value so it cannot reset post-pinch state.
    if (
      typeof msg.fontScale === 'number' &&
      msg.fontScale > 0 &&
      msg.fontScale !== scope.currentTextScale
    ) {
      scope.userScale = 1
      scope.panX = 0
      scope.panMoved = false
      fitPan(scope)
      applyTextScale(scope, msg.fontScale)
    }
  } else if (msg.type === 'set-font-style') {
    resetDocumentPredictiveEcho(scope)
    applyTerminalFontStyle(scope, msg.fontStyle, msg.fontFaceCss)
  } else if (msg.type === 'resize' || msg.type === 'reflow') {
    resetDocumentPredictiveEcho(scope)
    holdHostFrame(scope, msg)
    const update = msg.type === 'resize' ? resize : reflow
    afterLinkReplay(scope, () => update(scope, msg.cols!, msg.rows!))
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
    scope.pendingReplayScrollAnchor = null
    suspendSurfaceTouchGestures(scope)
    scope.committedTerm?.scrollToBottom()
    if (scope.term !== scope.committedTerm) {
      scope.term?.scrollToBottom()
    }
    if (scope.term) {
      panToNewestRows(scope)
    }
  } else if (msg.type === 'clear') {
    setDocumentPredictiveInitReplaying(scope, false)
    resetDocumentPredictiveEcho(scope)
    scope.pendingReplayScrollAnchor = null
    const updates = scope.linkReplay?.pending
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
    if (scope.term) {
      updates?.forEach((apply) => apply())
      scope.term.clear()
      scope.term.reset()
    }
    emitModesIfChanged(scope)
    emitKeyboardAvoidanceMetrics(scope)
    if (scope.selMode === 'select') {
      notify(scope, { type: 'selection-evicted' })
      cancelSelect(scope)
    }
  } else if (msg.type === 'stop-scroll') {
    suspendSurfaceTouchGestures(scope)
  } else if (msg.type === 'reset-zoom') {
    applyFitScale(scope, 'reset-zoom-msg')
  } else if (msg.type === 'set-interaction-active') {
    if (typeof msg.active === 'boolean') {
      scope.interactionActive = msg.active
      if (!msg.active) {
        resetDocumentPredictiveEcho(scope)
        suspendSurfaceTouchGestures(scope)
      }
    }
  } else if (msg.type === 'set-theme') {
    resetDocumentPredictiveEcho(scope)
    applyTerminalTheme(scope, msg.terminalTheme)
  } else if (msg.type === 'set-predictive-echo') {
    applyDocumentPredictiveEchoSettings(scope, msg.mode, msg.style)
  } else if (msg.type === 'predictive-input') {
    if (typeof msg.data === 'string') {
      handleDocumentPredictiveInput(
        scope,
        msg.data,
        typeof msg.seq === 'number' ? msg.seq : undefined
      )
    }
  } else if (msg.type === 'predictive-ack') {
    if (typeof msg.seq === 'number') {
      handleDocumentPredictiveAck(scope, msg.seq)
    }
  } else if (msg.type === 'predictive-reset') {
    resetDocumentPredictiveEcho(scope)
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
    resetDocumentPredictiveEcho(scope)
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
