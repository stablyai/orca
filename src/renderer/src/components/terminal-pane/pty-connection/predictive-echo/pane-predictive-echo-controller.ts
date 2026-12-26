import type { IDisposable } from '@xterm/xterm'
import type {
  PredictiveEchoMode,
  PredictiveEchoOverlayState,
  PredictiveEchoStyle,
  TerminalGridSnapshot
} from '../../../../../../shared/terminal/predictive-echo/contracts'
import { unseenLineEnd } from '../../../../../../shared/terminal/predictive-echo/command-start'
import { PredictiveEchoEngine } from '../../../../../../shared/terminal/predictive-echo/engine'
import {
  XTERM_COMPOSITION_SESSION_START_EVENT,
  hasPendingTerminalImeComposition
} from '../../input/ime/terminal-ime-composition-route'
import { isPaneReplaying } from '@/lib/pane-manager/terminal-replay/replay-guard'
import type { PanePredictiveEchoControllerSession } from './pane-predictive-echo-controller-session'
import { isRemotePredictiveEchoHost, wrapRemoteDrivingWrites } from './remote-echo-host'
import {
  readPanePredictiveEchoConfig,
  subscribePredictiveEchoSettings
} from './remote-echo-settings-sync'
import {
  createTerminalPredictiveEchoOverlay,
  type TerminalPredictiveEchoOverlay
} from './terminal-predictive-echo-overlay'
import { createXtermGridSnapshot } from './xterm-grid-snapshot'

export type PanePredictiveEchoController = {
  isRemote: () => boolean
  needsReconcile: () => boolean
  runForwardedInput: <T>(fn: () => T) => T
  onUserInput: (data: string, wasUserInput: boolean) => void
  onBoundaryInput: () => void
  reconcileAfterParse: () => void
  setForegroundProgram: (processName: string | null | undefined) => void
  setMode: (mode: PredictiveEchoMode) => void
  setStyle: (style: PredictiveEchoStyle) => void
  onResize: () => void
  onVisibilityChange: (visible: boolean) => void
  reset: () => void
  dispose: () => void
}

export function installPanePredictiveEcho(
  session: PanePredictiveEchoControllerSession
): PanePredictiveEchoController {
  let disposed = false
  let mode: PredictiveEchoMode = 'off'
  let style: PredictiveEchoStyle = 'underline'
  let foregroundProgram: string | null | undefined
  let engine: PredictiveEchoEngine | null = null
  let snapshot: TerminalGridSnapshot | null = null
  let overlay: TerminalPredictiveEchoOverlay | null = null
  let scrollDisposable: IDisposable | null = null
  let imeTarget: HTMLElement | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | null = null
  let armedDeadlineAt: number | null = null
  let forwardedInputDepth = 0
  let unsubscribeSettings: (() => void) | null = null
  /** Unseen input, until an engine takes it: where it ended the command line, or null. */
  let unseenInput: ReturnType<typeof unseenLineEnd> | undefined

  const readHostParams = () => ({
    executionHostId: session.transport.getExecutionHostId?.() ?? session.executionHostId,
    connectionId: session.transport.getConnectionId?.() ?? session.ownerContext?.connectionId,
    runtimeEnvironmentId:
      session.transport.getRuntimeEnvironmentId?.() ?? session.runtimeEnvironmentId
  })

  const computeIsRemote = (): boolean => isRemotePredictiveEchoHost(readHostParams())

  let remote = computeIsRemote()

  const clearExpiryTimer = (): void => {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    armedDeadlineAt = null
  }

  const syncExpiryTimer = (): void => {
    if (disposed || !engine) {
      clearExpiryTimer()
      return
    }
    const nextDeadlineAt = engine.getNextDeadlineAt()
    if (nextDeadlineAt === null) {
      clearExpiryTimer()
      return
    }
    if (armedDeadlineAt === nextDeadlineAt && expiryTimer !== null) {
      return
    }
    clearExpiryTimer()
    armedDeadlineAt = nextDeadlineAt
    const delayMs = Math.max(1, Math.ceil(nextDeadlineAt - performance.now()))
    expiryTimer = setTimeout(() => {
      expiryTimer = null
      armedDeadlineAt = null
      if (disposed || !engine) {
        return
      }
      applyOverlay(engine.expireStale(performance.now(), snapshot ?? undefined))
    }, delayMs)
  }

  const applyOverlay = (state: PredictiveEchoOverlayState): void => {
    if (state.visible && !overlay) {
      overlay = createTerminalPredictiveEchoOverlay(session.pane.terminal)
    }
    overlay?.render(state)
    syncExpiryTimer()
  }

  const reset = (): void => {
    clearExpiryTimer()
    if (engine) {
      const next = engine.reset(unseenInput)
      unseenInput = undefined
      overlay?.render(next)
    }
    overlay?.hide()
  }

  // Why: input the engine does not see (a key while prediction is off or paused, a paste or another
  // write that bypassed key input) may leave text on the command line, so its start is unknown until
  // the next Enter or Ctrl+C. Such input that ends in Enter or Ctrl+C ends the line like a seen one.
  const onBoundaryInput = (data = ''): void => {
    unseenInput = unseenLineEnd(data, snapshot ?? createXtermGridSnapshot(session.pane.terminal))
    reset()
  }

  const onImeStart = (): void => onBoundaryInput()

  const ensureEngine = (): PredictiveEchoEngine => {
    if (engine) {
      return engine
    }
    engine = new PredictiveEchoEngine({ mode, style })
    if (unseenInput !== undefined) {
      // Why: input it never saw before it existed decides where it learns the command start.
      reset()
    }
    if (foregroundProgram !== undefined) {
      engine.setForegroundProgram(foregroundProgram)
    }
    snapshot = createXtermGridSnapshot(session.pane.terminal)
    scrollDisposable = session.pane.terminal.onScroll(() => {
      if (disposed || !engine || !engine.hasPendingPredictions() || !snapshot) {
        return
      }
      applyOverlay(engine.expireStale(performance.now(), snapshot))
    })
    const el = session.pane.terminal.element ?? null
    if (el && typeof el.addEventListener === 'function') {
      imeTarget = el
      el.addEventListener(XTERM_COMPOSITION_SESSION_START_EVENT, onImeStart)
      el.addEventListener('compositionstart', onImeStart, true)
    }
    return engine
  }

  const teardownRuntime = (): void => {
    clearExpiryTimer()
    scrollDisposable?.dispose()
    scrollDisposable = null
    if (imeTarget) {
      imeTarget.removeEventListener(XTERM_COMPOSITION_SESSION_START_EVENT, onImeStart)
      imeTarget.removeEventListener('compositionstart', onImeStart, true)
      imeTarget = null
    }
    overlay?.dispose()
    overlay = null
    engine = null
    snapshot = null
  }

  // Intercept direct transport writes (shortcuts, paste, file drop, quick commands) on remote transports only.
  if (remote || typeof session.transport.onExecutionHostChange === 'function') {
    session.transport = wrapRemoteDrivingWrites(
      session.transport,
      () => forwardedInputDepth > 0,
      onBoundaryInput
    )
  }

  const applySettings = (): void => {
    if (disposed || !remote) {
      return
    }
    const next = readPanePredictiveEchoConfig(readHostParams())
    if (next.mode !== mode) {
      mode = next.mode
      if (engine) {
        applyOverlay(engine.setMode(mode))
      }
    }
    if (next.style !== style) {
      style = next.style
      if (engine) {
        applyOverlay(engine.setStyle(style))
      }
    }
  }

  const syncSettingsSubscription = (): void => {
    if (remote && !disposed) {
      applySettings()
      if (!unsubscribeSettings) {
        unsubscribeSettings = subscribePredictiveEchoSettings(applySettings)
      }
      return
    }
    if (unsubscribeSettings) {
      unsubscribeSettings()
      unsubscribeSettings = null
    }
  }

  syncSettingsSubscription()

  const unsubscribeExecutionHost =
    session.transport.onExecutionHostChange?.(() => {
      if (disposed) {
        return
      }
      const nextRemote = computeIsRemote()
      const changed = nextRemote !== remote
      remote = nextRemote
      syncSettingsSubscription()
      if (!remote) {
        teardownRuntime()
      } else if (changed) {
        reset()
      }
    }) ?? null

  const controller: PanePredictiveEchoController = {
    isRemote: () => remote,
    needsReconcile: () => !disposed && remote && engine !== null && engine.hasPendingPredictions(),
    runForwardedInput<T>(fn: () => T): T {
      forwardedInputDepth += 1
      try {
        return fn()
      } finally {
        forwardedInputDepth -= 1
      }
    },
    onUserInput(data, wasUserInput) {
      if (disposed || !remote || !wasUserInput) {
        return
      }
      if (
        mode === 'off' ||
        !session.deps.isVisibleRef.current ||
        isPaneReplaying(session.deps.replayingPanesRef, session.pane.id) ||
        hasPendingTerminalImeComposition(session.pane.terminal.element) ||
        !session.transport.isConnected() ||
        session.transport.isHoldingInput?.() === true ||
        session.transport.isViewportClaimInFlight?.() === true
      ) {
        onBoundaryInput(data)
        return
      }
      const activeEngine = ensureEngine()
      if (!snapshot) {
        return
      }
      applyOverlay(activeEngine.onUserInput({ data, now: performance.now() }, snapshot))
    },
    onBoundaryInput,
    reconcileAfterParse() {
      if (disposed || !remote || !engine || !snapshot || !engine.hasPendingPredictions()) {
        return
      }
      if (hasPendingTerminalImeComposition(session.pane.terminal.element)) {
        reset()
        return
      }
      // Defer reconciliation until DEC 2026 synchronized redraws complete so split TUI frames stay intact.
      if (session.pane.terminal.modes.synchronizedOutputMode) {
        return
      }
      applyOverlay(engine.reconcile(snapshot, performance.now()))
    },
    setForegroundProgram(processName) {
      foregroundProgram = processName
      if (!disposed && engine) {
        applyOverlay(engine.setForegroundProgram(processName))
      }
    },
    setMode(nextMode) {
      mode = nextMode
      if (!disposed && engine) {
        applyOverlay(engine.setMode(nextMode))
      }
    },
    setStyle(nextStyle) {
      style = nextStyle
      if (!disposed && engine) {
        applyOverlay(engine.setStyle(nextStyle))
      }
    },
    onResize: () => {
      if (!disposed) {
        reset()
      }
    },
    onVisibilityChange: (visible) => {
      if (!disposed && !visible) {
        reset()
      }
    },
    reset,
    dispose() {
      disposed = true
      unsubscribeSettings?.()
      unsubscribeSettings = null
      unsubscribeExecutionHost?.()
      teardownRuntime()
    }
  }

  session.predictiveEcho = controller
  return controller
}
