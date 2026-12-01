// The failure a terminal agent's turn ended on, worded as a chat worker's is.
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeStopFailureFact } from '../../../../claude/structured/journal/claude-usage-limits'
import { failureRequestError } from './chat-worker-error-words'
import { redactFailure } from './worker-turn-stop-wording'
import {
  failedLeadTurnFence,
  type WorkerRequestError,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentMainAgentVerdict } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { observeFailedWorkerTurn } from './failed-worker-turn-observation'

/** The typed failure a terminal agent's turn ended on; null when it named none Orca words. */
export function terminalRequestError(row: AgentStatusIpcPayload): WorkerRequestError | null {
  // A time-only reset is read against when the turn stopped: a pane restored later keeps that day.
  const failure = row.mainAgent?.failure
  const codex = row.agentType === 'codex' && failure
  const fact =
    row.agentType === 'claude'
      ? claudeStopFailureFact(failure, row.mainAgent?.stateStartedAt ?? Date.now())
      : codex
        ? agentSessionFailureFact(
            ['usage_limit_exceeded', 'usageLimitExceeded'].includes(codex.error)
              ? 'usageLimitReached'
              : 'providerResponseFailed',
            { detail: providerDiagnostic(codex.message ?? '', 'person') }
          )
        : null
  if (!fact) {
    return null
  }
  const agent = codex ? 'codex' : 'claude'
  const words = agentSessionFailureWords(fact, {
    agentName: codex ? 'Codex' : 'Claude',
    provider: agent,
    surface: 'row'
  })
  const error = failureRequestError(words.text, fact)
  const text = redactFailure(error.text)
  const detail = error.detail && redactFailure(error.detail)
  const resetsAt = fact.kind === 'usageLimitReached' ? fact.usageLimit?.resetsAt : undefined
  return {
    text,
    ...(detail ? { detail } : {}),
    kind: fact.kind,
    heldByWaits: true,
    ...(resetsAt !== undefined ? { usageLimit: { resetsAt } } : {}),
    facts: {
      stopReason: 'errored',
      agent,
      turnOutcome: 'failure',
      failureKind: fact.kind,
      error: text,
      ...(detail ? { detail } : {}),
      ...(resetsAt !== undefined ? { resetsAt: new Date(resetsAt).toISOString() } : {})
    }
  }
}

export function reportTerminalWorkerFailure(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  from: string,
  row: AgentStatusIpcPayload,
  requestError: WorkerRequestError | null,
  lastOutput: string | undefined,
  deps: WorkerTurnStopReportDeps
): boolean {
  if (
    agentMainAgentVerdict(row) !== 'failure' ||
    requestError?.kind === 'usageLimitReached' ||
    (target.kind === 'local' && !db.getWorkerDispatch(target.dispatch.id))
  ) {
    return false
  }
  observeFailedWorkerTurn(
    db,
    target,
    `failure:${failedLeadTurnFence(row.mainAgent?.stateStartedAt ?? row.stateStartedAt)}`,
    {
      from,
      text: requestError?.text ?? 'The agent ended its turn with an error.',
      detail: requestError?.detail ?? lastOutput,
      kind: requestError?.kind
    },
    deps
  )
  return true
}
