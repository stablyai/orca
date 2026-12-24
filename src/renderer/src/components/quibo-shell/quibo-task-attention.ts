import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboAttentionItem } from './quibo-attention-items'
import { matchCards } from './quibo-card-tickets'
import { engineTaskId } from './quibo-task-items'
import type { QuiboWorkItems } from './quibo-work-items'

export type QuiboTaskAttention = 'person' | 'failed-ci'

export type QuiboTaskAttentionLookup = {
  /** By the id of the task's row; a Notion card stands for its ticket. */
  byTaskId: ReadonlyMap<string, QuiboTaskAttention>
}

/** The bell's items for one organisation, looked up from a task row. */
export function collectTaskAttention(
  items: readonly QuiboAttentionItem[],
  workItems: QuiboWorkItems,
  orgName: string,
  cards: readonly NotionTask[]
): QuiboTaskAttentionLookup {
  const approvals = new Map(workItems.approvals.map((approval) => [approval.key, approval]))
  const tickets = new Map(workItems.tickets.map((ticket) => [ticket.key, ticket]))
  const byTaskId = new Map<string, QuiboTaskAttention>()
  const add = (key: string, next: QuiboTaskAttention): void => {
    if (byTaskId.get(key) !== 'person') {
      byTaskId.set(key, next)
    }
  }
  for (const { group, key, source } of items) {
    const ticketId = approvals.get(key)?.ticketId ?? tickets.get(key)?.id
    if (ticketId && (!source || source.orgName === orgName)) {
      add(engineTaskId(ticketId), group === 'failed-ci' ? 'failed-ci' : 'person')
    }
  }
  // Why: a card that may mean two tickets is marked when either needs the person; a mark acts on nothing.
  const own = workItems.tickets.filter(({ source }) => !source || source.orgName === orgName)
  for (const [cardId, found] of matchCards(cards, own)) {
    for (const { id } of found) {
      const attention = byTaskId.get(engineTaskId(id))
      if (attention) {
        add(cardId, attention)
      }
    }
  }
  return { byTaskId }
}
