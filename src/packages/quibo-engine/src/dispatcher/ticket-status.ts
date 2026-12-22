import {
  EngineError,
  type Actor,
  type ClaimRef,
  type Database,
  type EngineContext,
  type Id,
  type TicketStatus
} from '../contracts'
import { createTicketService } from '../tickets'
import { writeMove, type Move } from './position'

/** Writes only while the claim is ours; a release waits until the write has committed. Says if it wrote. */
export function setTicketStatusWhileClaimed(
  context: EngineContext,
  actor: Actor,
  claim: ClaimRef & { machineId: Id },
  /** Null leaves it as it is. */
  status: TicketStatus | null,
  reason: string,
  /** False keeps what a person made of the ticket meanwhile. */
  mayReplace: (current: TicketStatus) => boolean = () => true,
  move?: Move | null
): Promise<boolean> {
  return context.db.transaction(async (tx) => {
    // Ticket before claim, as claim() locks them; NO KEY lets a release still log its event.
    const [ticket] = await tx.query<{ claim_number: number; status: TicketStatus }>(
      'SELECT claim_number, status FROM tickets WHERE id = $1 FOR NO KEY UPDATE',
      [claim.ticketId]
    )
    const db: Database = { ...context.db, query: tx.query, transaction: (work) => work(tx) }
    const bound = { ...context, db }
    // Expired still counts until released or reclaimed, or an offline result would be dropped.
    const [ours] = await tx.query(
      `SELECT 1 FROM claims
       WHERE ticket_id = $1 AND lease_id = $2 AND claim_number = $3 FOR UPDATE`,
      [claim.ticketId, claim.leaseId, claim.claimNumber]
    )
    // A takeover pulled from central moves the ticket's number but leaves our old claims row.
    const current = Boolean(ours) && ticket.claim_number === claim.claimNumber
    if (current && !mayReplace(ticket.status)) {
      return false
    }
    if (current && move) {
      await writeMove(bound, tx, actor, claim, move)
    }
    if (current && status) {
      const tickets = createTicketService(bound)
      await setTicketStatus({ ...bound, tickets }, actor, claim.ticketId, status, reason)
    }
    return current
  })
}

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

/** A status read misses a reopen that an approval or a later write has already covered. */
export async function countPersonReopens(
  context: EngineContext,
  actor: Actor,
  ticketId: string
): Promise<number> {
  const history = await context.tickets.history(actor, ticketId)
  return history.filter(({ type, author, data }) => {
    const { changes } = data
    return (
      type === 'ticket.updated' &&
      author.kind === 'person' &&
      typeof changes === 'object' &&
      changes !== null &&
      'status' in changes &&
      changes.status === 'open'
    )
  }).length
}
