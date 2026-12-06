import { handleMsg, type TerminalHostMessage } from './host-message-router'
import { notify, reportEngineError } from './host-notify'
import { laidOutCellBox } from '../viewport/laid-out-cell-box'
import { prepareTerminal } from '../engine/terminal-init'
import { refreshTerminalSurface } from '../engine/webgl-recovery'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentHostFrame } from '../document-host-seams'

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
      scope.reportedCellBox = laidOutCellBox(scope)
      notify(scope, { type: 'web-ready', cellBox: scope.reportedCellBox?.cellBox ?? null })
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

// Detach document callbacks on disposal even if the browser's font promise stays pending.
function observeFontCompletion(loaded: Promise<FontFace[]>, completion: TerminalFontCompletion) {
  loaded.then(
    () => completion.loaded?.(),
    () => completion.failed?.()
  )
}

export function stopMessageBridge(scope: TerminalDocumentScope) {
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
