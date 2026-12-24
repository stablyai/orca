import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalTimelineItemResult } from './journal-timeline-resolution'
import type { JournalTimelineView } from './journal-timeline-view'

export function keepSavedToolTiming(
  view: Pick<JournalTimelineView, 'itemBody'>,
  result: JournalTimelineItemResult,
  keepsSaved?: true
): JournalTimelineItemResult {
  if (!keepsSaved || result.kind !== 'resolved') {
    return result
  }
  const { item } = result
  const { body } = item
  if (body.kind !== 'tool-call') {
    return result
  }
  const saved = view.itemBody(agentJournalItemKey(item.identity))
  if (saved?.kind !== 'tool-call' || saved.callId !== body.callId || !saved.observedTiming) {
    return result
  }
  const timing = saved.observedTiming
  const next = body.observedTiming
  return {
    ...result,
    item: {
      ...item,
      body: {
        ...body,
        observedTiming: {
          ...timing,
          ...(timing.completedAt === undefined &&
          next?.startedAt === timing.startedAt &&
          next.completedAt !== undefined &&
          Number.isFinite(next.completedAt) &&
          next.completedAt >= timing.startedAt
            ? { completedAt: next.completedAt }
            : {})
        }
      }
    }
  }
}
