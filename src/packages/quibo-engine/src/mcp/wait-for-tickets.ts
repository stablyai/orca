import { setTimeout as sleep } from 'node:timers/promises'
import type { Id, Ticket, TicketStatus } from '../contracts'
import { waitsForLaunch } from '../tickets/waits-for-launch'

export type WatchedTicket = { ticketId: Id; after?: number }

// A `waiting` ticket goes on by itself; these do not move without someone.
const SETTLED: ReadonlySet<TicketStatus> = new Set([
  'done',
  'cancelled',
  'needs-approval',
  'needs-owner'
])

/** Tickets that ended or need someone, as soon as there is one; empty when time is up. */
export async function waitForTickets(
  get: (id: Id) => Promise<Ticket>,
  watched: readonly WatchedTicket[],
  { waitMs, pollMs }: { waitMs: number; pollMs: number }
): Promise<{ settled: Ticket[]; working: Ticket[] }> {
  const until = performance.now() + waitMs
  for (;;) {
    const tickets = await Promise.all(watched.map(({ ticketId }) => get(ticketId)))
    const isNews = (ticket: Ticket, index: number): boolean =>
      ticket.version > (watched[index].after ?? -1) &&
      (SETTLED.has(ticket.status) || waitsForLaunch(ticket))
    const settled = tickets.filter(isNews)
    const left = until - performance.now()
    if (settled.length > 0 || left <= 0) {
      return { settled, working: tickets.filter((ticket) => !settled.includes(ticket)) }
    }
    await sleep(Math.min(pollMs, left))
  }
}
