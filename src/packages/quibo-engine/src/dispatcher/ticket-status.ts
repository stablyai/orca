import {
  EngineError,
  type Actor,
  type EngineContext,
  type Id,
  type TicketStatus
} from '../contracts'

/** Writes only real changes, and never over a person's stop or cancel. */
export async function setTicketStatus(
  context: EngineContext,
  actor: Actor,
  ticketId: Id,
  status: TicketStatus,
  reason: string
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const ticket = await context.tickets.get(actor, ticketId)
    if (ticket.status === 'stopping' || ticket.status === 'cancelled') {
      return
    }
    // An unchanged write would bump updatedAt, which times a never-seen pinned machine.
    if (ticket.status === status && ticket.reason === reason) {
      return
    }
    try {
      await context.tickets.update(actor, ticketId, ticket.version, { status, reason })
      return
    } catch (error) {
      if (!(error instanceof EngineError && error.code === 'stale-version')) {
        throw error
      }
    }
  }
}
