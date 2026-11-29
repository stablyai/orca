import { isClaudeQueryClosed } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  providerExitObserved,
  startupAcquisitionRefusal,
  withObservedProviderExit
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { claudeStartFailure, claudeStartupAnswer } from '../../sdk-transport/claude-startup-failure'
import type { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'

/** A physical exit waits briefly for initialize's answer, which the start's verdict weighs
 *  against the exit; a query closed by that exit is no answer. */
export async function claudeStartupAnswerAfterExit(
  connection: Pick<ClaudeStreamJsonConnection, 'startupFailure'>,
  control: Promise<unknown>,
  exit: unknown
): Promise<AgentSessionStartFailure> {
  const outcome = await withTimeout(
    control.then(
      () => undefined,
      (error: unknown) => error
    ),
    2_000,
    undefined
  )
  return claudeStartFailure([
    connection.startupFailure?.(),
    isClaudeQueryClosed(outcome) ? undefined : outcome,
    exit
  ])
}

/** Orca's own record of the exit an SDK report describes, which carries what ended it, such as a
 *  missing CLI; the start's verdict weighs it against the report. */
export async function claudeExitForReport(
  connection: Pick<ClaudeStreamJsonConnection, 'exited'>,
  error: unknown
): Promise<unknown> {
  return error instanceof Error &&
    (claudeStartupAnswer(error) === 'reported' || isClaudeQueryClosed(error)) &&
    connection.exited
    ? withTimeout<unknown>(connection.exited, 2_000, undefined)
    : undefined
}

/** The custom Command's refusal once its pipes drain, when it ran and exited unheard or its stderr
 *  carries a typed refusal; undefined for the stock CLI, a typed cause, or any weaker evidence. Every
 *  startup branch that settles on a physical exit asks this first, so no branch outruns the verdict. */
export async function claudeCustomCommandRefusal(
  connection: Pick<ClaudeStreamJsonConnection, 'customCommandExit'>,
  cause: unknown
): Promise<Error | undefined> {
  if (!connection.customCommandExit || startupAcquisitionRefusal(cause)) {
    return undefined
  }
  const verdict = await connection.customCommandExit(cause instanceof Error ? cause : undefined, {
    refusalOnly: true
  })
  return verdict && startupAcquisitionRefusal(verdict) ? verdict : undefined
}

/** An exit before publication can follow initialize's answer, which only publication reads. */
export async function claudeStartupError(
  error: unknown,
  connection: ClaudeStreamJsonConnection | null
): Promise<unknown> {
  const refusal = startupAcquisitionRefusal(error)
  if (refusal || !connection) {
    return refusal ?? error
  }
  if (providerExitObserved(error)) {
    // A custom Command that ran and exited unheard never spoke Claude's protocol, so no answer can come.
    const custom = await connection.customCommandExit?.(error instanceof Error ? error : undefined)
    return custom && startupAcquisitionRefusal(custom)
      ? custom
      : claudeStartupAnswerAfterExit(connection, connection.initializationResult(), custom ?? error)
  }
  const result = connection.startupFailure?.()
  return result ? claudeStartFailure([result, error]) : error
}

/** An unexpected exit, and when it ends the start: a delivered initialize answer outranks it. The
 *  start's root-exit receipt is taken now, before the answer join can delay it. */
export function claudeStartupExit(
  error: Error,
  connection: ClaudeStreamJsonConnection | null,
  events?: Pick<StructuredAgentSessionEventSink, 'observeRootExit'>
): [exited: Error, ended: Promise<unknown>] {
  events?.observeRootExit?.()
  // Mark in place because the fault report may retain this error object.
  const exited = withObservedProviderExit(error)
  return [exited, claudeStartupError(exited, connection)]
}
