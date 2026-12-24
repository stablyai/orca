import { setTimeout as sleep } from 'node:timers/promises'
import type { Id, TicketEvent, TicketStatus } from '../contracts'
import type { EngineConnection } from './engine-connection'
import { print } from './output'

const POLL_MS = 500

// Statuses that will not move on without a person, or without something else changing.
const STOPS: Partial<Record<TicketStatus, string>> = {
  done: '',
  cancelled: '',
  waiting: 'It goes on by itself once that changes.',
  'needs-approval': 'Answer with: approve <ticket>',
  'needs-owner': 'It needs its owner before it can run again.'
}

const OWNER_HINT = 'Only the owner can answer, with: approve <ticket>'

export function describeEvent(event: TicketEvent): string {
  const said = typeof event.data.text === 'string' ? event.data.text : JSON.stringify(event.data)
  return `${event.createdAt}  ${event.author.kind}  ${event.type}  ${said}`
}

/** Prints what happens to a ticket until it settles. Exit code 0 only for done. */
export async function followTicket(engine: EngineConnection, ticketId: Id): Promise<number> {
  let printed = 0
  for (;;) {
    // Status first, so the history read after it includes the change that settled the ticket.
    const ticket = await engine.call('tickets', 'get', ticketId)
    const history = await engine.call('tickets', 'history', ticketId)
    const news = history.filter((item) => item.sequence > printed)
    const comments = news.some(({ type }) => type === 'ticket.commented')
      ? await engine.call('tickets', 'comments', ticketId)
      : []
    for (const event of news) {
      print(describeEvent(event))
      const said = comments.find(({ id }) => id === event.data.messageId)
      if (said) {
        print(said.body)
      }
      printed = event.sequence
    }
    const hint = STOPS[ticket.status]
    // Once answered it stays needs-approval until the dispatcher picks the answer up.
    const pending =
      ticket.status === 'needs-approval'
        ? (await engine.call('approvals', 'list', ticketId)).filter(
            (item) => item.decision === 'pending'
          )
        : []
    const resuming = ticket.status === 'needs-approval' && pending.length === 0
    if (hint !== undefined && !resuming) {
      print(`#${ticket.number}`, ticket.status, ticket.reason ?? '')
      if (hint) {
        print(pending.some((item) => item.approver === 'owner') ? OWNER_HINT : hint)
      }
      return ticket.status === 'done' ? 0 : 1
    }
    await sleep(POLL_MS)
  }
}
