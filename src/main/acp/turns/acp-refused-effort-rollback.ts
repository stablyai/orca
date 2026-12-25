import { errorMessage } from '../../../shared/errors/error-message'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

type OptionSetter = (
  key: 'interactionMode' | 'model' | 'thinking' | 'effort' | 'fastMode',
  value: string
) => Promise<unknown>

export type RefusedEffortRestore =
  | { ok: true }
  | { ok: false; option: 'model' | 'effort'; reason: string; sessionClosed: boolean }

/** Puts back the model and effort a send switched away from before refusing its effort. */
export function refusedEffortRollback(
  session: Pick<AcpStructuredSession, 'options' | 'journalClosed'>,
  requestedEffort: string | undefined,
  setOption: OptionSetter,
  checksEffortAtSend: boolean,
  /** Closes a session whose restore failed, since its agent may still run the rejected switch. */
  retire?: (error: Error) => void
): (() => Promise<RefusedEffortRestore>) | undefined {
  if (!checksEffortAtSend || !requestedEffort) {
    return undefined
  }
  const previous = session.options.read().current
  const failed = (option: 'model' | 'effort', error: unknown): RefusedEffortRestore => {
    // Native write deadlines leave the connection open, so retirement closes the session first.
    retire?.(error instanceof Error ? error : new Error(errorMessage(error)))
    return {
      ok: false,
      option,
      reason: errorMessage(error),
      sessionClosed: Boolean(session.journalClosed)
    }
  }
  return async () => {
    if (!previous.model || session.options.read().current.model === previous.model) {
      return { ok: true }
    }
    try {
      await setOption('model', previous.model)
    } catch (error) {
      return failed('model', error)
    }
    if (
      previous.effort !== undefined &&
      session.options.read().current.effort !== previous.effort
    ) {
      try {
        await setOption('effort', previous.effort)
      } catch (error) {
        return failed('effort', error)
      }
    }
    return { ok: true }
  }
}

/** Names a failed restore and a closed session, so the refusal never suggests resending on it. */
export function refusedEffortRefusal(
  value: string,
  restored: RefusedEffortRestore | undefined
): AgentSessionOptionRejectedError {
  const detail =
    restored && !restored.ok
      ? `the selected model has no ${value} reasoning effort, and restoring the previous ${restored.option} failed (${restored.reason}). ${
          restored.sessionClosed
            ? 'The session has closed. Reopen the chat and try again'
            : 'Choose another effort and send again'
        }`
      : `the selected model has no ${value} reasoning effort. Choose another effort and send again`
  return withProviderDiagnostic(
    new AgentSessionOptionRejectedError(detail),
    providerDiagnostic(detail, 'person')
  )
}
