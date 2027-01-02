import type {
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import {
  INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  historyContentBytes,
  measureHistoryItem,
  submissionBytesByItemId
} from './agent-session-history-page-bounds'

// Labels are best effort for the life of the host. Never put them into replay rows or saved outcomes.
const recent = new Map<string, NonNullable<AgentJournalTurnLifecycle['tokenUsage']>>()
const MAX_TURNS = 2048

function key(sessionId: string, turn: AgentJournalTurnLifecycle): string {
  return JSON.stringify([sessionId, turn.turnId, turn.completedAt])
}

export function rememberTurnSpend(
  sessionId: string,
  turn: AgentJournalTurnLifecycle,
  usage: NonNullable<AgentJournalTurnLifecycle['tokenUsage']>
): void {
  if (turn.completedAt === undefined) {
    return
  }
  const id = key(sessionId, turn)
  recent.delete(id)
  recent.set(id, usage)
  if (recent.size > MAX_TURNS) {
    const first = recent.keys().next()
    if (!first.done) {
      recent.delete(first.value)
    }
  }
}

function withTurnSpend(sessionId: string, item: AgentJournalRenderItem): AgentJournalRenderItem {
  const { body } = item
  if (body.kind !== 'turn' || body.completedAt === undefined || !isRootAgentJournalItem(item)) {
    return item
  }
  const tokenUsage = recent.get(key(sessionId, body))
  return tokenUsage ? { ...item, body: { ...body, tokenUsage } } : item
}

// Hydration and gap resets also arrive as tail pages. Use the smaller target
// for optional labels on every tail, even when the reader can take a larger page.
export function turnSpendBudget(
  budget: number,
  direction?: AgentSessionHistoryPage['direction']
): number {
  return direction === 'tail' ? Math.min(budget, INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES) : budget
}

export function withoutTurnSpend(item: AgentJournalRenderItem): AgentJournalRenderItem {
  if (item.body.kind !== 'turn' || !item.body.tokenUsage) {
    return item
  }
  const { tokenUsage: _usage, ...body } = item.body
  return { ...item, body }
}

export function withPageSpend(
  page: AgentSessionHistoryPage,
  budget: number
): AgentSessionHistoryPage {
  if (!recent.size) {
    return page
  }
  const items = page.items.map((item) => withTurnSpend(page.sessionId, item))
  if (items.every((item, i) => item === page.items[i])) {
    return page
  }
  // A label must never push an item off the page or change the continuation cursor.
  const bytes = historyContentBytes(
    items.map(measureHistoryItem),
    page.removedItemIds,
    submissionBytesByItemId(page.submissions)
  )
  return bytes <= turnSpendBudget(budget, page.direction) ? { ...page, items } : page
}
