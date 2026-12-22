// The failure a terminal agent's turn ended on, worded as a chat worker's is.
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeStopFailureFact } from '../../../../claude/structured/journal/claude-usage-limits'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../../providers/accounts/automatic-switch-adapter'
import { failureRequestError } from './chat-worker-error-words'
import { redactFailure } from './worker-turn-stop-wording'
import type { TerminalLimitSwitchOutcome } from '../../../terminal/recovery/terminal-usage-limit'
import type { resolveTerminalWorkerDispatch } from './terminal-worker-dispatch'
import {
  sendWorkerReport,
  stopReportId,
  type WorkerRequestError,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export type TerminalAdapterLimitMatch = {
  provider: AutomaticSwitchProvider
  label: string
  limit: AutomaticSwitchTerminalLimit
}

/** The typed failure a terminal agent's turn ended on; null when it named none Orca words. */
export function terminalRequestError(
  row: AgentStatusIpcPayload,
  options?: { adapterLimit?: TerminalAdapterLimitMatch | null; reasonText?: string }
): WorkerRequestError | null {
  const adapterLimit = options?.adapterLimit
  // A time-only reset is read against when the turn stopped: a pane restored later keeps that day.
  const fact = adapterLimit
    ? agentSessionFailureFact('usageLimitReached', {
        ...(adapterLimit.limit.resetsAt !== undefined && {
          usageLimit: { resetsAt: adapterLimit.limit.resetsAt }
        }),
        detail: providerDiagnostic(row.mainAgent?.failure?.message ?? '', 'person')
      })
    : row.agentType === 'claude'
      ? claudeStopFailureFact(row.mainAgent?.failure, row.mainAgent?.stateStartedAt ?? Date.now())
      : null
  if (!fact) {
    return null
  }
  const provider = adapterLimit?.provider ?? 'claude'
  const words = agentSessionFailureWords(fact, {
    agentName: adapterLimit?.label ?? 'Claude',
    ...(provider === 'claude' || provider === 'codex' ? { provider } : {}),
    surface: 'row'
  })
  const error = failureRequestError(words.text, fact)
  const text = `${redactFailure(error.text)}${options?.reasonText ? ` ${options.reasonText}` : ''}`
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
      agent: row.agentType ?? 'claude',
      turnOutcome: 'failure',
      failureKind: fact.kind,
      error: text,
      ...(detail ? { detail } : {}),
      ...(resetsAt !== undefined ? { resetsAt: new Date(resetsAt).toISOString() } : {})
    }
  }
}

// The pane may belong to someone else now. Report only to the original assignment.
export async function reportFailedReconnect(
  waiting: Extract<TerminalLimitSwitchOutcome, { outcome: 'waiting-for-terminal' }>,
  original: NonNullable<ReturnType<typeof resolveTerminalWorkerDispatch>>,
  failure: WorkerRequestError,
  turnEndedAt: number,
  deps: WorkerTurnStopReportDeps
): Promise<void> {
  const result = await waiting.reconnected
  if (result.outcome !== 'unmoved' && !(result.outcome === 'moved' && !result.continued)) {
    return
  }
  const db = deps.getDb()
  if (!db || db !== original.db || db.isWorkerStopRequested(waiting.dispatchId)) {
    return
  }
  const reason = result.outcome === 'unmoved' && result.reasonText
  const text = reason ? `${failure.text} ${reason}` : failure.text
  sendWorkerReport(
    db,
    original.target,
    {
      from: original.handle,
      reason: 'errored',
      lastOutput: undefined,
      requestError: { ...failure, text, facts: { ...failure.facts, error: text } }
    },
    stopReportId(waiting.dispatchId, `reconnect:${turnEndedAt}`),
    deps
  )
}
