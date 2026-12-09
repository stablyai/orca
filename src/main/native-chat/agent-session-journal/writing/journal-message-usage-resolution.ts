import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalResolvedItem } from './journal-timeline-resolution'
import type { JournalTimelineView } from './journal-timeline-view'

export type JournalMessageUsageResolution = {
  kind: 'message-usage'
  identity: AgentJournalItemIdentity
  usage: NonNullable<AgentJournalMessageItem['usage']>
  usageContext?: AgentJournalMessageItem['usageContext']
}

export function resolveJournalMessageUsage(
  view: Pick<JournalTimelineView, 'item'>,
  resolution: JournalMessageUsageResolution
): JournalResolvedItem | null {
  const held = view.item(agentJournalItemKey(resolution.identity))
  if (held?.body.kind !== 'message' || held.body.role !== 'assistant') {
    return null
  }
  return {
    identity: resolution.identity,
    body: {
      ...held.body,
      usage: resolution.usage,
      ...(resolution.usageContext ? { usageContext: resolution.usageContext } : {})
    },
    ...(held.turnScope ? { turnScope: held.turnScope } : {})
  }
}
