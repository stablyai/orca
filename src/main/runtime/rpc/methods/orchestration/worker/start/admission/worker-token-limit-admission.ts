import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { UnsentRequestError } from '../../../../../../orchestration/federation/unsent-request-error'
import type { WorkerStartInput } from '../worker-start-input'

type LimitedStart = Pick<WorkerStartInput, 'maxTokens' | 'terminal'>

const COUNTED_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex'])

function refusal(reason: string): OrchestrationError {
  return new OrchestrationError(
    'invalid_argument',
    `--max-tokens ${reason}. No effects were applied.`,
    { effectsApplied: false }
  )
}

export function serverTokenLimitError(serverName: string): UnsentRequestError {
  const { code, message, data } = refusal(
    `needs a newer Orca on '${serverName}', which cannot enforce it. Update Orca there and try again`
  )
  return new UnsentRequestError(code, message, data)
}

/** A limit nobody enforces is worse than none, so a start that cannot count or stop is refused. */
export function refuseUnenforceableTokenLimit(
  params: LimitedStart,
  start: { agent: string | undefined; mode: AgentLaunchModeReceipt }
): void {
  if (!params.maxTokens) {
    return
  }
  if (params.terminal) {
    throw refusal(
      'cannot combine with --terminal, because Orca never closes an agent it did not start and so could not stop it'
    )
  }
  if (!start.agent || !COUNTED_AGENTS.has(start.agent)) {
    throw refusal('is supported only for Claude and Codex workers')
  }
  if (start.mode.mode !== 'structured') {
    throw refusal(
      `needs a worker in Chat mode, but this one would start in a terminal (${start.mode.reason})`
    )
  }
}

/** The new workspace could not run a chat after all; its agent has not started yet. */
export function terminalTokenLimitError(): OrchestrationError {
  return new OrchestrationError(
    'invalid_argument',
    '--max-tokens needs a worker in Chat mode, but the new workspace can only run a terminal agent, so no agent was started.'
  )
}
