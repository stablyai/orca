import {
  agentSessionAcquireFailure,
  agentSessionStartFailure,
  AgentSessionStartFailure,
  type AgentSessionStartAnswer
} from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { readFailedPiExtension } from '../../../shared/agent-session/failures/agent-session-failure-details'
import type { PiRpcConnection } from './rpc-session-contracts'
import { JsonlRpcAgentExitError } from '../../jsonl-rpc/agent-connection'
import { JsonlRpcResponseError } from '../../jsonl-rpc/peer-reply'

/** Pi declares no temporary startup answers. Only its process's own exit, once its output
 *  drained, leaves a start unanswered; a closed stream alone proves no exit. */
export const piStartupAnswer: AgentSessionStartAnswer = (cause) => {
  if (cause instanceof JsonlRpcResponseError) {
    return 'final'
  }
  return cause instanceof JsonlRpcAgentExitError ? 'exited' : undefined
}

// Only the throwing frame identifies the extension. Later frames can belong to innocent callers.
function crashedPiExtension(stderr: string): string | undefined {
  const lines = stderr.trimEnd().split(/\r?\n/)
  if (!/^Node\.js v\d+\.\d+\.\d+$/.test(lines.pop() ?? '')) {
    return undefined
  }
  const lastError = lines.findLastIndex((line) => /^[A-Za-z]*Error: /.test(line))
  const frame = lines[lastError + 1]
  if (lastError === -1 || !frame?.startsWith('    at ')) {
    return undefined
  }
  const name = frame
    .replaceAll('\\', '/')
    .match(
      /\/npm\/node_modules\/((?:@[^/]+\/)?pi-[^/]+)\/(?:(?!node_modules\/)[\w.-]+\/)*[\w.-]+\.[cm]?[jt]s:\d+:\d+\)?$/
    )?.[1]
  return readFailedPiExtension(name)
}

export function piStartFailure(
  error: unknown,
  exited = false,
  connection?: Pick<PiRpcConnection, 'stderrTail'>
): AgentSessionStartFailure {
  const failure = agentSessionStartFailure(error, piStartupAnswer, exited)
  const { fact } = failure
  if (
    (fact.kind !== 'startFailed' && fact.kind !== 'providerStartFailed') ||
    fact.requestTimeout ||
    fact.refusal ||
    fact.argumentProblem ||
    fact.startFinal
  ) {
    return failure
  }
  const tail = connection?.stderrTail?.()
  const failedPiExtension = tail && crashedPiExtension(tail)
  return failedPiExtension
    ? new AgentSessionStartFailure(
        failure.cause,
        'never',
        agentSessionFailureFact('startFailed', { failedPiExtension, startFinal: true })
      )
    : failure
}

export function piAcquireFailure(error: unknown): unknown {
  return agentSessionAcquireFailure(error, piStartupAnswer)
}
