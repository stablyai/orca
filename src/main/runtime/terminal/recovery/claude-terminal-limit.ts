import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AutomaticSwitchTerminalLimit } from '../../../providers/accounts/automatic-switch-adapter'
import { claudeStopFailureFact } from '../../../claude/structured/journal/claude-usage-limits'

export function detectClaudeTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number
): AutomaticSwitchTerminalLimit | null {
  const f = row.mainAgent?.failure
  if (/session or weekly (?:usage )?limit/i.test(f?.message ?? '')) {
    return null
  }
  const at = claudeLimitTurnEnd(row) ?? row.mainAgent?.stateStartedAt ?? now
  const fact = claudeStopFailureFact(f, at)
  const lim = fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null
  return lim && row.model ? { ...lim, group: row.model } : lim
}

// When StopFailure opens the turn, the pane and lead can both retain an older idle timestamp.
export type Turn = Pick<AgentStatusIpcPayload, 'agentType' | 'turnStartedAt' | 'turnEndedAt'>
export function claudeLimitTurnEnd({ agentType, turnStartedAt, turnEndedAt }: Turn) {
  return agentType === 'claude' && turnStartedAt === turnEndedAt ? turnEndedAt : undefined
}

export function observedClaudeLimit(change: AgentPaneChange) {
  const row = change.kind === 'observed' && change.idleBoundary
  if (
    !row ||
    row.sessionBoundary ||
    row.structuredHost ||
    row.providerSessionOnly ||
    row.observation?.origin !== 'hook' ||
    row.observation.kind !== 'transition' ||
    row.turnEndDisposition !== 'identified' ||
    claudeLimitTurnEnd(row) === undefined ||
    row.mainAgent?.outcome !== 'failure'
  ) {
    return null
  }
  return detectClaudeTerminalUsageLimit(row, change.at) ? row : null
}

export function workerStopStamp(row: AgentStatusIpcPayload) {
  const end = claudeLimitTurnEnd(row)
  return end !== undefined && detectClaudeTerminalUsageLimit(row, end) ? end : row.stateStartedAt
}
