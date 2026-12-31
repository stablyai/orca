import { parseTerminalKittyKeyboardFlags } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { resetSmoothScrollOffset } from '../viewport/normal-buffer-smooth-scroll'
import { stopSurfaceTouchGestures } from '../surface-input/surface-touch-gesture-stop'
import { clearLongPress } from '../surface-input/tap-dispatch'
import { emitKeyboardAvoidanceMetrics } from '../viewport/keyboard-avoidance-metrics'
import { MOBILE_TERMINAL_CARET_OPTIONS } from '../../terminal-webview-html/theme'
import { ESC } from '../surface-input/escape-introducers'
import { notify } from '../host-bridge/host-notify'
import { reportLaidOutCellBox } from '../viewport/laid-out-cell-box'
import { terminalFontPxForScale } from '../../preferences/terminal-text-scales'
import { applyTerminalFontStyle, terminalFontOptions } from '../viewport/text-scaling'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { scheduleDocumentFrame } from '../document-frame-registry'
import { applyFitScale } from '../viewport/fit-scale'
import { resizeTerminal } from '../viewport/resize-terminal'
import { MOVED_PANE_SUBSCRIBE_SCROLLBACK_ROWS } from '#shared/terminal/replay/terminal-scrollback-policy'
import { isTerminalOscLinkRanges } from '#shared/terminal/links/terminal-osc-link-ranges'
import { setDocumentPredictiveInitReplaying } from './predictive-echo'
import {
  isAltScreenActive,
  normalizeInitialData,
  updateMouseModeFromData
} from '../surface-input/mouse-mode-decset-scan'
import { attachLegacyOscLinks, matchingLegacyLinks } from '../surface-input/osc-link-tap'
import { attachOsc52ClipboardBridge } from './osc52-clipboard-bridge'
import {
  attachProgramStatusQueryReplies,
  attachTerminalQueryReplyBridge,
  resetTerminalDataReplyAuthority
} from './query-reply'
import { cancelSelect } from '../selection/selection-mode'
import { beginTerminalSurfaceSwap, commitTerminalSurfaceSwap } from './surface-swap'
import { attachTermObservers } from './term-observers'
import { attachSearchAddon, rerunTerminalFind } from './terminal-find'
import { applyTerminalTheme } from './terminal-theme'
import { attachWebglAddon, cancelWebglContextRecovery } from './webgl-recovery'
import {
  afterWritesDrained,
  enqueueWrite,
  enqueueWriteBoundary,
  pumpWrites,
  resetWriteQueue
} from './write-queue'
import { activateOrcaTerminalUnicodeProvider } from '#shared/terminal/appearance/terminal-unicode-provider'

function openTerminal(scope: TerminalDocumentScope, cols: number, rows: number) {
  const term = scope.createTerminal({
    cols,
    rows,
    theme: scope.terminalTheme,
    minimumContrastRatio: scope.terminalMinimumContrastRatio,
    ...terminalFontOptions(scope),
    fontSize: terminalFontPxForScale(scope.currentTextScale),
    scrollback: scope.scrollbackRows,
    // Parser query replies need stdin enabled; native still validates their grammar.
    disableStdin: false,
    cursorBlink: MOBILE_TERMINAL_CARET_OPTIONS.cursorBlink,
    cursorStyle: MOBILE_TERMINAL_CARET_OPTIONS.cursorStyle,
    showCursorImmediately: MOBILE_TERMINAL_CARET_OPTIONS.showCursorImmediately,
    cursorInactiveStyle: MOBILE_TERMINAL_CARET_OPTIONS.cursorInactiveStyle,
    convertEol: false,
    allowProposedApi: true
  })
  scope.term = term
  attachOsc52ClipboardBridge(scope, term)
  attachProgramStatusQueryReplies(scope, term)
  term.open(scope.surface!)
  attachWebglAddon(scope, true)
  activateUnicode(scope, term)
  attachSearchAddon(scope, term)
  return term
}

function activateUnicode(scope: TerminalDocumentScope, term: TerminalDocumentTerminal) {
  try {
    const unicodeAddon = scope.createUnicode11Addon()
    if (unicodeAddon) {
      term.loadAddon(unicodeAddon)
      activateOrcaTerminalUnicodeProvider(term)
    }
  } catch {}
}

// Build before ready to report measured cells at the app’s text scale; first init resizes and reuses the engine.
export function prepareTerminal(scope: TerminalDocumentScope) {
  // Measure without showing the temporary empty grid/caret.
  scope.surface!.style.visibility = 'hidden'
  try {
    scope.committedTerm = openTerminal(scope, 80, 24)
    scope.provisionalTerm = scope.committedTerm
  } catch {
    // Let init retry and report failure through its normal error path.
    scope.surface!.style.visibility = ''
    try {
      scope.term?.dispose()
    } catch {}
    scope.term = null
  }
}

export function init(
  scope: TerminalDocumentScope,
  cols: number,
  rows: number,
  initialData: unknown,
  nextTheme: Parameters<typeof applyTerminalTheme>[1],
  nextFontScale: unknown,
  preserveScroll: boolean,
  nextOscLinks: unknown,
  kittyKeyboardFlags: unknown,
  nextFontStyle?: unknown,
  fontFaceCss?: unknown
) {
  // Replay replaces the scroll target; retire momentum and pending drags belonging to the old one.
  stopSurfaceTouchGestures(scope)
  resetSmoothScrollOffset(scope)
  clearLongPress(scope)
  scope.tapCandidate = null
  if (typeof nextFontScale === 'number' && nextFontScale > 0) {
    scope.currentTextScale = nextFontScale
  }
  if (nextFontStyle !== undefined) {
    applyTerminalFontStyle(scope, nextFontStyle, fontFaceCss)
  }
  // Use distance from bottom across width reflow because row counts/cell positions change; null remains bottom-pinned.
  const prevB =
    preserveScroll && scope.term && scope.term.buffer && scope.term.buffer.active
      ? scope.term.buffer.active
      : null
  // A hidden replay never moved what the reader sees, so one that overtakes it keeps its anchor.
  const supersededAnchorRows = scope.pendingTerm ? scope.pendingReplayScrollAnchorRows : null
  const scrollAnchorRows = !preserveScroll
    ? -1
    : (supersededAnchorRows ??
      (prevB ? Math.max(0, (prevB.baseY || 0) - (prevB.viewportY || 0)) : -1))
  scope.terminalGeneration++
  const gen = scope.terminalGeneration
  const reused = scope.provisionalTerm
  scope.provisionalTerm = null
  // Snapshot queries must never reach live PTY input; each replacement earns reply authority anew.
  resetTerminalDataReplyAuthority(scope)
  if (!reused) {
    cancelWebglContextRecovery(scope)
    scope.webglAddon = null
  }
  scope.ready = false
  resetWriteQueue(scope)
  scope.statusDotPendingSelector = false
  scope.writesDraining = false
  scope.afterDrainCallbacks = []
  scope.initRows = rows || 24
  scope.firstDataPending = true
  scope.smoothScrollOffsetY = 0
  scope.wheelAccumDeltaY = 0
  scope.mouseModeScanTail = ''
  scope.trackedMouseTrackingMode = 'none'
  scope.mouseEncodingKnown = false
  scope.sgrMouseMode = false
  scope.sgrMousePixelsMode = false
  // lastEmittedModes stays what native last received, so a cleared snapshot still publishes its modes.
  scope.keyboardModes.adoptSnapshot(
    typeof initialData === 'string' ? initialData : '',
    parseTerminalKittyKeyboardFlags(kittyKeyboardFlags)
  )
  const replayData = normalizeInitialData(initialData)
  // Mirror only replayed modes after normal-buffer prefixes are discarded.
  updateMouseModeFromData(scope, replayData)
  scope.activeAltScreenSnapshot = isAltScreenActive(replayData)
  scope.pendingReplayScrollAnchorRows = scope.activeAltScreenSnapshot ? null : scrollAnchorRows
  setDocumentPredictiveInitReplaying(scope, true)
  // Pre-ready engines already occupy the committed surface; only replacements need hidden replay.
  const surfaceSwap = reused ? null : beginTerminalSurfaceSwap(scope)

  applyTerminalTheme(scope, nextTheme)
  let nextTerm: TerminalDocumentTerminal
  if (reused) {
    nextTerm = reused
    scope.term = reused
    reused.reset()
    reused.options.scrollback = scope.scrollbackRows
    reused.options.fontSize = terminalFontPxForScale(scope.currentTextScale)
    reused.resize(cols || 80, rows || 24)
    // Seed the reported grid so its first box change can trigger one DOM-column refit.
    if (scope.reportedCellBox) {
      scope.reportedCellBox = { ...scope.reportedCellBox, cols: reused.cols, rows: reused.rows }
    }
  } else {
    nextTerm = openTerminal(scope, cols || 80, rows || 24)
    scope.pendingTerm = nextTerm
  }
  if (typeof replayData === 'string' && replayData.length > 0) {
    // Do not reset the pen after replay; later live output continues the host TUI’s attributes.
    const replay = enqueueWrite(scope, `${ESC}[0m${replayData}`)
    if (isTerminalOscLinkRanges(nextOscLinks) && nextOscLinks.length > 0) {
      // Live writes queued before ready can already replace the snapshot's labels.
      const { cols: sourceCols, rows: sourceRows } = nextTerm
      const sourceScrollback = nextTerm.options.scrollback
      const linkReplay: NonNullable<TerminalDocumentScope['linkReplay']> = {
        pending: new Set(),
        submitted: 0,
        limits: []
      }
      scope.linkReplay = linkReplay
      enqueueWriteBoundary(scope, () => {
        // Optional xterm internals must never stall ready or live write acknowledgements.
        try {
          const resized =
            nextTerm.cols !== sourceCols ||
            nextTerm.rows !== sourceRows ||
            linkReplay.limits.length > 0
          // A moved pane's snapshot can have more history than this phone retains.
          const buffer = nextTerm.buffer.active
          const possiblyTrimmed =
            buffer.type === 'normal' &&
            sourceScrollback < MOVED_PANE_SUBSCRIBE_SCROLLBACK_ROWS &&
            buffer.length === nextTerm.rows + sourceScrollback
          const validate = () => {
            const createProbe = (cols: number, rows: number, scrollback: number) => {
              const probe = scope.createTerminal({
                cols,
                rows,
                scrollback,
                disableStdin: true,
                allowProposedApi: true,
                logLevel: 'off'
              })
              activateUnicode(scope, probe)
              return probe
            }
            const source = createProbe(
              sourceCols,
              sourceRows,
              Math.max(sourceScrollback, MOVED_PANE_SUBSCRIBE_SCROLLBACK_ROWS)
            )
            let target: TerminalDocumentTerminal | undefined
            try {
              target = createProbe(nextTerm.cols, nextTerm.rows, sourceScrollback)
              return matchingLegacyLinks(
                source,
                target,
                nextTerm,
                replay,
                nextOscLinks,
                linkReplay.limits
              )
            } finally {
              source.dispose()
              target?.dispose()
            }
          }
          attachLegacyOscLinks(
            nextTerm,
            nextOscLinks,
            resized || possiblyTrimmed ? validate : undefined
          )
        } catch {}
        if (linkReplay.pending.size === 0) {
          scope.linkReplay = undefined
        }
      })
    }
  }

  cancelSelect(scope)
  attachTermObservers(scope)
  attachTerminalQueryReplyBridge(scope, nextTerm, gen)

  scheduleDocumentFrame(scope, function () {
    if (gen !== scope.terminalGeneration) {
      return
    }
    scope.ready = true
    scope.everReady = true
    afterWritesDrained(scope, function () {
      if (gen !== scope.terminalGeneration) {
        return
      }
      if (surfaceSwap) {
        commitTerminalSurfaceSwap(scope, surfaceSwap, nextTerm)
      } else {
        scope.surface!.style.visibility = ''
      }
      // Replay lands at bottom; restore only readers who had scrolled upward before reflow.
      const anchorRows = scope.pendingReplayScrollAnchorRows ?? 0
      if (anchorRows > 0 && scope.term && scope.term.buffer && scope.term.buffer.active) {
        try {
          scope.term.scrollToLine(Math.max(0, (scope.term.buffer.active.baseY || 0) - anchorRows))
        } catch {}
      }
      setDocumentPredictiveInitReplaying(scope, false)
      applyFitScale(scope, 'init-replay')
      // Hidden renderers may not paint yet; report the available box at ready too.
      reportLaidOutCellBox(scope)
      rerunTerminalFind(scope)
      notify(scope, { type: 'ready', cols, rows })
      scope.onInitShown?.()
    })
  })
}

export function write(scope: TerminalDocumentScope, data: string) {
  updateMouseModeFromData(scope, data, true)
  scope.keyboardModes.scan(data)
  enqueueWrite(scope, data)
  pumpWrites(scope, scope.terminalGeneration)
  // Refit once after first live output reveals a wider line; later chunks preserve manual zoom.
  if (scope.firstDataPending) {
    scope.firstDataPending = false
    const gen = scope.terminalGeneration
    afterWritesDrained(scope, function () {
      // Resized text waiting for the host's grid is fitted when that lands.
      if (gen !== scope.terminalGeneration || scope.resizeHoldTimer !== null) {
        return
      }
      applyFitScale(scope, 'first-data')
    })
  }
}

export function resize(scope: TerminalDocumentScope, cols: number, rows: number) {
  if (!scope.term) {
    return
  }
  scope.initRows = rows || scope.initRows
  resizeTerminal(scope, cols || scope.term.cols, rows || scope.term.rows)
  emitKeyboardAvoidanceMetrics(scope)
  applyFitScale(scope, 'resize-msg')
  notify(scope, { type: 'ready', cols, rows })
}

// Invalidate queued init frames by generation and dispose both committed and pending-swap engines, deduping identical instances.
export function stopTerminalInit(scope: TerminalDocumentScope) {
  scope.terminalGeneration++
  resetWriteQueue(scope)
  for (const terminal of new Set([scope.term, scope.committedTerm])) {
    try {
      terminal?.dispose()
    } catch {}
  }
  scope.term = null
  scope.committedTerm = null
  scope.provisionalTerm = null
}
