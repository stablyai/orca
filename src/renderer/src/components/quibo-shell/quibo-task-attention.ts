import type { QuiboAttentionItem } from './quibo-attention-items'
import type { QuiboWorkItems } from './quibo-work-items'

export type QuiboTaskAttention = 'person' | 'failed-ci'

export type QuiboTaskAttentionLookup = {
  /** By engine ticket id. */
  byTicketId: ReadonlyMap<string, QuiboTaskAttention>
  /** By lower-case title, the only thing a Notion card shares with its engine ticket. */
  byTitle: ReadonlyMap<string, QuiboTaskAttention>
}

export const attentionTitle = (title: string): string => title.trim().toLowerCase()

/** The bell's items for one organisation, looked up from a task row. */
export function collectTaskAttention(
  items: readonly QuiboAttentionItem[],
  workItems: QuiboWorkItems,
  orgName: string
): QuiboTaskAttentionLookup {
  const approvals = new Map(workItems.approvals.map((approval) => [approval.key, approval]))
  const tickets = new Map(workItems.tickets.map((ticket) => [ticket.key, ticket]))
  const byTicketId = new Map<string, QuiboTaskAttention>()
  const byTitle = new Map<string, QuiboTaskAttention>()
  // Why: a title that two tickets share is marked when either needs the person; a mark acts on nothing.
  const add = (map: Map<string, QuiboTaskAttention>, key: string, next: QuiboTaskAttention) => {
    if (map.get(key) !== 'person') {
      map.set(key, next)
    }
  }
  for (const { group, key, source } of items) {
    if (source && source.orgName !== orgName) {
      continue
    }
    const attention = group === 'failed-ci' ? 'failed-ci' : 'person'
    const approval = approvals.get(key)
    const ticket = approval ? approval.ticket : tickets.get(key)
    const ticketId = approval?.ticketId ?? ticket?.id
    if (ticketId) {
      add(byTicketId, ticketId, attention)
    }
    // An internal ticket is never a card's, even with the same title.
    if (ticket && !ticket.internal) {
      add(byTitle, attentionTitle(ticket.title), attention)
    }
  }
  return { byTicketId, byTitle }
}
