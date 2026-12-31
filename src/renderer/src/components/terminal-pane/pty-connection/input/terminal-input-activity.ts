import {
  createTerminalInputEchoDelay,
  noteTerminalInputAwaitingEcho,
  type TerminalInputEchoDelay
} from '../output/terminal-input-echo-delay'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import type { WritePtyOutputToXterm } from '../output/write-pty-output-to-xterm'
import { useAppStore } from '@/store'
import { requestTerminalWritePipelineProbe } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { subscribeToTerminalInputData } from '../../input/terminal-user-input-signal'
import {
  markLastTerminalInputUntyped,
  recordTerminalUntypedInput
} from '../../input/terminal-typed-input'
import {
  isTerminalHoverOrWheelReportOnly,
  isTerminalPointerReportOnly
} from '#shared/terminal/input/terminal-untyped-input'

export type TerminalInputActivity = {
  lastTerminalInputAt: number
  lastInteractiveRedrawInputAt: number
  inputEchoDelay: TerminalInputEchoDelay
  markTerminalInputSent: () => void
  markInteractiveRedrawInput: () => void
  recordTerminalInputForHibernation: () => void
  recordRealUserTerminalInput: () => void
  userInputActivity: { hasUserInputSignal: boolean; dispose: () => void }
  recordTerminalInputForHibernationFallback: () => void
  markAcceptedTerminalInputSent: () => void
}

export function initializeTerminalInputActivityState(
  session: Pick<
    ConnectPanePtySession,
    'lastTerminalInputAt' | 'lastInteractiveRedrawInputAt' | 'inputEchoDelay'
  >
): void {
  session.lastTerminalInputAt = Number.NEGATIVE_INFINITY
  session.lastInteractiveRedrawInputAt = Number.NEGATIVE_INFINITY
  session.inputEchoDelay = createTerminalInputEchoDelay()
}

type TerminalInputActivitySession = PaneSessionBase & TerminalInputActivity & WritePtyOutputToXterm

export function installTerminalInputActivity(session: TerminalInputActivitySession): void {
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
  // Record real input from xterm’s core signal; onData also carries query replies that falsely prevent hibernation. Fall back only if that signal is absent.
  session.recordRealUserTerminalInput = (): void => {
    session.recordTerminalInputForHibernation()
  }
  let escapesEnter = false
  session.userInputActivity = subscribeToTerminalInputData(
    session.pane.terminal,
    (data, wasUserInput) => {
      // Why: TUIs with any-motion mouse reporting (Codex) turn a passing pointer into user input that kept idle panes awake.
      if (!wasUserInput || isTerminalHoverOrWheelReportOnly(data)) {
        return
      }
      // A dropped connection refuses the key, so the draft stays as it was.
      const accepted = session.transport.isConnected()
      // Enter alone sends the prompt; after a backslash it only starts a new line.
      const sendsPrompt = accepted && data === '\r' && !escapesEnter
      if (accepted && !isTerminalPointerReportOnly(data)) {
        escapesEnter = data.replace('\x1b[201~', '').endsWith('\\')
      }
      // Why: publishing synchronously made the key wait on every store subscriber before reaching the PTY.
      queueMicrotask(() => {
        if (session.disposed) {
          return
        }
        if (isTerminalPointerReportOnly(data)) {
          recordTerminalUntypedInput(session.deps.tabId, session.pane.leafId, session.transport)
          return
        }
        session.recordRealUserTerminalInput()
        if (sendsPrompt) {
          markLastTerminalInputUntyped(
            session.deps.tabId,
            session.pane.leafId,
            session.transport,
            undefined
          )
        }
      })
    }
  )
  session.recordTerminalInputForHibernationFallback = (): void => {
    if (!session.userInputActivity.hasUserInputSignal) {
      session.recordTerminalInputForHibernation()
    }
  }
}

type AcceptedTerminalInputActivitySession = Pick<
  ConnectPanePtySession,
  | 'markAcceptedTerminalInputSent'
  | 'markTerminalInputSent'
  | 'agentCompletionCoordinator'
  | 'recordTerminalInputForHibernationFallback'
>

export function bindAcceptedTerminalInputActivity(
  session: AcceptedTerminalInputActivitySession
): void {
  session.markAcceptedTerminalInputSent = (): void => {
    session.markTerminalInputSent()
    session.agentCompletionCoordinator.observeInputActivity()
    session.recordTerminalInputForHibernationFallback()
  }
}
