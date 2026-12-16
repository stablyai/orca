import { journalMcpApp } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalResolvedItem } from '../agent-session-journal/writing/journal-timeline-resolution'
import type { JournalTimelineView } from '../agent-session-journal/writing/journal-timeline-view'

export type AppRowRevision = JournalResolvedItem & {
  kind: 'literal-if-present'
  expectedAppRevision?: string
}

export function resolveAppRow(
  view: Pick<JournalTimelineView, 'item'>,
  revision: AppRowRevision
): JournalResolvedItem | null {
  const current = view.item(agentJournalItemKey(revision.identity))
  if (!current) {
    return null
  }
  if (
    revision.expectedAppRevision &&
    (current.body.kind !== 'tool-call' ||
      journalMcpApp(current.body)?.revision !== revision.expectedAppRevision)
  ) {
    return null
  }
  return revision
}
