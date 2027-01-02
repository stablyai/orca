import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { AgentTurnFailure } from '#shared/agent-status/lifecycle/main-agent-status'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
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
  const lim = claudeTurnUsageLimit(row, f, row.mainAgent?.stateStartedAt ?? now)
  return lim && row.model ? { ...lim, group: row.model } : lim
}

export function claudeTurnUsageLimit(
  turn: Turn,
  failure: AgentTurnFailure | undefined,
  stateStartedAt: number,
  requireExplicitZone = false
): AgentSessionUsageLimit | null {
  const fact = claudeStopFailureFact(
    failure,
    claudeLimitTurnEnd(turn) ?? stateStartedAt,
    requireExplicitZone
  )
  return fact?.kind === 'usageLimitReached' ? (fact.usageLimit ?? {}) : null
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
