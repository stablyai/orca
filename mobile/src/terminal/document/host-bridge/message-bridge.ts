import { handleMsg, type TerminalHostMessage } from './host-message-router'
import { notify, reportEngineError } from './host-notify'
import { cancelDocumentFrame, scheduleDocumentFrame } from '../document-frame-registry'
import { laidOutCellBox } from '../viewport/laid-out-cell-box'
import { prepareTerminal } from '../engine/terminal-init'
import { refreshTerminalSurface } from '../engine/webgl-recovery'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentHostFrame } from '../document-host-seams'

const MAX_READY_CELL_BOX_FRAMES = 6
// Bound cell-box frame waiting so a non-drawing WebView still emits web-ready promptly.
const READY_CELL_BOX_FALLBACK_MS = 80

// Parse at the router boundary so native JSON transport and embedded object sends share one message shape.
export function handleIncomingMessage(
  scope: TerminalDocumentScope,
  frame: TerminalDocumentHostFrame
) {
  let msg: TerminalHostMessage
  try {
    msg = typeof frame === 'string' ? JSON.parse(frame) : frame
  } catch {
    return
  }
  try {
    handleMsg(scope, msg!)
  } catch (ex) {
    reportEngineError(
      scope,
      msg && msg.type === 'init' ? 'terminal init failed' : 'terminal message failed',
      ex,
      msg && msg.type === 'init' && !scope.everReady
    )
  }
}

// Native receives events and may lack its engine script; embedded hosts call send and import the engine before startup.
export function startMessageBridge(scope: TerminalDocumentScope) {
  scope.uninstallHostTransport = scope.installHostTransport((frame) =>
    handleIncomingMessage(scope, frame)
  )
  const reportReady = () => {
    if (!scope.uninstallHostTransport) {
      return
    }
    if (scope.hasEngine()) {
      // Ready must carry xterm’s measured cell box to size the first host subscription.
      if (scope.start().shown) {
        prepareTerminal(scope)
      }
      let readyEmitted = false
      const finishWebReady = () => {
        if (readyEmitted || !scope.uninstallHostTransport) {
          return
        }
        readyEmitted = true
        cancelReadyCellBoxWait(scope)
        scope.reportedCellBox = laidOutCellBox(scope)
        notify(scope, { type: 'web-ready', cellBox: scope.reportedCellBox?.cellBox ?? null })
      }
      const emitWebReady = (remainingFrames: number) => {
        if (readyEmitted || !scope.uninstallHostTransport) {
          return
        }
        scope.reportedCellBox = laidOutCellBox(scope)
        if (
          !scope.reportedCellBox &&
          scope.term &&
          remainingFrames > 0 &&
          typeof requestAnimationFrame === 'function'
        ) {
          const frameId = scheduleDocumentFrame(scope, () => emitWebReady(remainingFrames - 1))
          if (frameId !== -1) {
            const existing = readyCellBoxWaits.get(scope)
            if (existing) {
              existing.frameId = frameId
            } else {
              readyCellBoxWaits.set(scope, {
                frameId,
                timer: setTimeout(finishWebReady, READY_CELL_BOX_FALLBACK_MS)
              })
            }
            return
          }
        }
        finishWebReady()
      }
      emitWebReady(scope.start().shown ? MAX_READY_CELL_BOX_FRAMES : 0)
    } else {
      reportEngineError(scope, 'terminal engine missing', 'xterm failed to load', true)
    }
  }
  // Load the 1.1 MB Nerd Font symbols asynchronously so web-ready (and terminal.subscribe) starts immediately;
  // when symbols finish decoding, evict fallback glyphs from the WebGL atlas and repaint.
  if (document.fonts && !document.fonts.check(...TERMINAL_FONT_PROBE)) {
    const symbolCompletion: TerminalFontCompletion = { loaded: null, failed: null }
    symbolFontCompletions.set(scope, symbolCompletion)
    symbolCompletion.loaded = () => {
      symbolFontCompletions.delete(scope)
      try {
        scope.webglAddon?.clearTextureAtlas?.()
      } catch {}
      refreshTerminalSurface(scope)
    }
    observeFontCompletion(document.fonts.load(...TERMINAL_FONT_PROBE), symbolCompletion)
  }
  // Only the picked monospace face determines cell metrics for first fit.
  if (scope.terminalFontLoad) {
    return waitForTerminalFont(scope, reportReady)
  }
  reportReady()
}

const FONT_READY_TIMEOUT_MS = 2000
// One glyph per bundled face, so check and load cover both.
const TERMINAL_FONT_PROBE = [
  '13px "Orca Nerd Font Symbols", "Orca Terminal Symbols"',
  '\ue0b0\u23f5'
] as const

function waitForTerminalFont(scope: TerminalDocumentScope, reportReady: () => void) {
  return new Promise<void>((resolve, reject) => {
    let canceled = false
    let ready = false
    const finish = () => {
      clearTimeout(timer)
      if (canceled || ready) {
        return
      }
      ready = true
      try {
        reportReady()
        resolve()
      } catch (error) {
        reject(error)
      }
    }
    const timer = setTimeout(finish, FONT_READY_TIMEOUT_MS)
    const faceLoad = scope.terminalFontLoad
    scope.cancelFontReadiness = () => {
      canceled = true
      clearTimeout(timer)
      resolve()
    }
    void Promise.resolve(faceLoad).then(
      () => {
        if (!canceled) {
          scope.cancelFontReadiness = null
          finish()
        }
      },
      () => {
        if (!canceled) {
          scope.cancelFontReadiness = null
          finish()
        }
      }
    )
  })
}

type TerminalFontCompletion = { loaded: (() => void) | null; failed: (() => void) | null }

const symbolFontCompletions = new WeakMap<TerminalDocumentScope, TerminalFontCompletion>()

type ReadyCellBoxWait = {
  frameId: number | null
  timer: ReturnType<typeof setTimeout> | null
}

const readyCellBoxWaits = new WeakMap<TerminalDocumentScope, ReadyCellBoxWait>()

function cancelReadyCellBoxWait(scope: TerminalDocumentScope) {
  const wait = readyCellBoxWaits.get(scope)
  if (!wait) {
    return
  }
  readyCellBoxWaits.delete(scope)
  if (wait.frameId !== null) {
    cancelDocumentFrame(scope, wait.frameId)
  }
  if (wait.timer !== null) {
    clearTimeout(wait.timer)
  }
}

// Detach document callbacks on disposal even if the browser's font promise stays pending.
function observeFontCompletion(loaded: Promise<FontFace[]>, completion: TerminalFontCompletion) {
  loaded.then(
    () => completion.loaded?.(),
    () => completion.failed?.()
  )
}

export function stopMessageBridge(scope: TerminalDocumentScope) {
  cancelReadyCellBoxWait(scope)
  const symbolCompletion = symbolFontCompletions.get(scope)
  if (symbolCompletion) {
    symbolCompletion.loaded = null
    symbolCompletion.failed = null
    symbolFontCompletions.delete(scope)
  }
  scope.cancelFontReadiness?.()
  scope.cancelFontReadiness = null
  if (scope.uninstallHostTransport) {
    scope.uninstallHostTransport()
    scope.uninstallHostTransport = null
  }
}
