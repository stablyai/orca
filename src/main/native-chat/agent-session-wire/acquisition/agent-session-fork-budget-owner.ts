import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  AgentJournalBotUsageOwnerSchema,
  type AgentJournalBotUsageOwnerCapture
} from '../../../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import type { AgentSessionForkedFrom } from '../../../../shared/agent-session/lifecycle/records/agent-session-forked-from'

export function captureForkBudgetOwner(
  request: { forkedFrom?: AgentSessionForkedFrom },
  fork: { sessionId: string; itemId: string } | undefined,
  deps: AgentJournalBotUsageOwnerCapture
): void {
  if (!fork) {
    return
  }
  const owner = deps.captureBotUsageOwner?.(fork.sessionId)
  request.forkedFrom = {
    sessionId: fork.sessionId,
    itemId: fork.itemId,
    childBoundary: { kind: 'start' },
    botUsageOwner: AgentJournalBotUsageOwnerSchema.parse(
      owner ?? {
        kind: 'unknown',
        reason: 'unavailable',
        unmeteredSources: [`structured-session:${fork.sessionId}`]
      }
    )
  }
}

export function captureFoundingBudgetOwner(
  deps: AgentJournalBotUsageOwnerCapture,
  record: AgentSessionRecord
) {
  return () => deps.captureBotUsageOwner?.(record.sessionId, record.location, record) ?? null
}
