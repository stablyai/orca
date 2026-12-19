import {
  createTerminalInputEchoDelay,
  noteTerminalInputAwaitingEcho
} from '../output/terminal-input-echo-delay'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { useAppStore } from '@/store'
import { requestTerminalWritePipelineProbe } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { isDispatchingStartupPaste } from '../../input/paste/terminal-pane-paste-dispatch'
import { subscribeToTerminalUserInput } from '../../input/terminal-user-input-signal'

export function initializeTerminalInputActivityState(session: ConnectPanePtySession): void {
  session.lastTerminalInputAt = Number.NEGATIVE_INFINITY
  session.lastInteractiveRedrawInputAt = Number.NEGATIVE_INFINITY
  session.inputEchoDelay = createTerminalInputEchoDelay()
}

export function installTerminalInputActivity(session: ConnectPanePtySession): void {
  session.markTerminalInputSent = (): void => {
    session.lastTerminalInputAt = performance.now()
    session.markInteractiveRedrawInput()
  }
  session.markInteractiveRedrawInput = (): void => {
    session.lastInteractiveRedrawInputAt = performance.now()
    noteTerminalInputAwaitingEcho(session.inputEchoDelay, session.lastInteractiveRedrawInputAt)
    if (session.synchronizedForegroundOutputActive) {
      session.synchronizedForegroundFrameInteractive = true
      session.synchronizedForegroundInteractivePresentPending = true
    }
    // Why: input must probe a wedged xterm even when the PTY produces no renderer output.
    requestTerminalWritePipelineProbe(session.pane.terminal)
  }
  session.recordTerminalInputForHibernation = (): void => {
    useAppStore.getState().recordTerminalInput(session.cacheKey)
  }
  session.userInputActivityDisposable = subscribeToTerminalUserInput(session.pane.terminal, () => {
    if (session.disposed) {
      return
    }
    // Cancel before queued delivery can append to a line the user has started editing.
    if (
      session.pendingStartupCommand?.appendEnter === false &&
      !isDispatchingStartupPaste(session.pane.terminal)
    ) {
      session.pendingStartupCommand = null
    }
    // Defer store notifications until xterm has forwarded the input via onData.
    queueMicrotask(() => {
      if (!session.disposed) {
        session.recordTerminalInputForHibernation()
      }
    })
  })
  session.recordTerminalInputForHibernationFallback = (): void => {
    if (session.userInputActivityDisposable === null) {
      session.recordTerminalInputForHibernation()
    }
  }
}

export function bindAcceptedTerminalInputActivity(session: ConnectPanePtySession): void {
  session.markAcceptedTerminalInputSent = (): void => {
    session.markTerminalInputSent()
    session.agentCompletionCoordinator.observeInputActivity()
    session.recordTerminalInputForHibernationFallback()
  }
}
