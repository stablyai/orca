import {
  EngineError,
  type Actor,
  type EngineContext,
  type Id,
  type Queryable,
  type Ticket
} from '../contracts'
import { forbid, requireWrite } from './access'
import { refuseHeldElsewhere } from './held-elsewhere'
import { toTicket, type TicketRow } from './ticket-row'

/** Links tickets of one change across apps, so each can be read next to the others. */
export async function linkTickets(
  context: EngineContext,
  actor: Actor,
  ticketId: Id,
  toTicketId: Id | null
): Promise<Ticket> {
  if (actor.role === 'cloud-runner') {
    forbid('A cloud runner can only report status')
  }
  if (toTicketId === ticketId) {
    throw new EngineError('invalid', 'A ticket cannot be linked to itself')
  }
  const now = context.clock.now()

  async function move(tx: Queryable, ticket: Ticket, groupId: Id | null, text: string) {
    if (ticket.groupId === groupId) {
      return ticket
    }
    const [row] = await tx.query<TicketRow>(
      `UPDATE tickets SET group_id = $2, version = version + 1, updated_at = $3
       WHERE id = $1 RETURNING *`,
      [ticket.id, groupId, now]
    )
    await context.events.append(tx, {
      ticketId: ticket.id,
      author: actor,
      type: groupId ? 'ticket.linked' : 'ticket.unlinked',
      data: { groupId, text }
    })
    return toTicket(row)
  }

  return context.db.transaction(async (tx) => {
    const ids = toTicketId === null ? [ticketId] : [ticketId, toTicketId]
    for (const id of ids) {
      await requireWrite(tx, actor, id, now)
      await refuseHeldElsewhere(tx, id)
    }
    // In one order, so two people linking the same pair do not wait on each other.
    const rows = await tx.query<TicketRow>(
      'SELECT * FROM tickets WHERE id = ANY($1) ORDER BY id FOR UPDATE',
      [ids]
    )
    const [ticket, other] = ids.map((id) => {
      const row = rows.find((each) => each.id === id)
      if (!row) {
        throw new EngineError('not-found', 'No such ticket')
      }
      return toTicket(row)
    })
    if (!other) {
      return move(tx, ticket, null, 'No longer linked to other tickets')
    }
    // Not random: two computers that link the same pair while offline agree on it.
    const groupId = other.groupId ?? other.id
    if (ticket.groupId && ticket.groupId !== groupId) {
      const [shared] = await tx.query(
        'SELECT 1 FROM tickets WHERE group_id = $1 AND id <> $2 LIMIT 1',
        [ticket.groupId, ticket.id]
      )
      if (shared) {
        throw new EngineError(
          'invalid',
          `#${ticket.number} is linked to other tickets already: unlink it first`
        )
      }
    }
    await move(tx, other, groupId, `Linked with #${ticket.number} ${ticket.title}`)
    return move(tx, ticket, groupId, `Linked with #${other.number} ${other.title}`)
  })
}
