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

export function withSavedCall<T extends { body: AgentJournalItemBody; keepsSavedCall?: true }>(
  resolution: T,
  saved: AgentJournalItemBody | undefined
): T {
  const { body } = resolution
  if (!resolution.keepsSavedCall || saved?.kind !== 'tool-call' || body.kind !== 'tool-call') {
    return resolution
  }
  const output = body.output ?? saved.output
  // Its name is a fallback, but a given input stands.
  const input = body.input ?? saved.input
  const images = body.outputImagePaths ?? saved.outputImagePaths
  const mcpApp = body.mcpApp ?? saved.mcpApp
  const merged = {
    ...body,
    name: saved.name,
    input,
    ...(output ? { output } : {}),
    ...(images ? { outputImagePaths: images } : {}),
    ...(mcpApp ? { mcpApp } : {})
  }
  return { ...resolution, body: merged }
}
