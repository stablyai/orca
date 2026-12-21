import type { Actor, ClaimRef, EngineContext, TicketStatus } from '../contracts'

export const OUTRUN_REASON =
  'Another machine claimed this ticket while one was offline. Check the work of both.'

/** A ticket in one of these already waits on someone, or on the run that holds it. */
export const OUTRUN_KEEPS: TicketStatus[] = [
  'running',
  'stopping',
  'needs-approval',
  'needs-owner',
  'cancelled'
]

export const keepsOutrun = (status: unknown): boolean =>
  OUTRUN_KEEPS.some((kept) => kept === status)

/** Flags a ticket whose result we are dropping, if another machine has claimed it since. */
export async function flagDroppedResult(
  context: EngineContext,
  actor: Actor,
  claim: ClaimRef,
  rejected: TicketStatus | 'result',
  dropped = true
): Promise<void> {
  if (!dropped) {
    return
  }
  try {
    await context.db.transaction(async (tx) => {
      const [ticket] = await tx.query<{ claim_number: number; status: TicketStatus }>(
        'SELECT claim_number, status FROM tickets WHERE id = $1 FOR NO KEY UPDATE',
        [claim.ticketId]
      )
      // A release, cancel or reopen drops a result too; only a takeover needs a person.
      const [takeover] = await tx.query(
        `SELECT 1 AS found FROM events WHERE ticket_id = $1 AND type = 'claim.claimed'
         AND (data->>'claimNumber')::int > $2 AND data->>'machineId' <> $3`,
        [claim.ticketId, claim.claimNumber, actor.machineId]
      )
      if (!ticket || !takeover) {
        return
      }
      // The claim number makes push hold back the new holder's `done`.
      await context.events.append(tx, {
        ticketId: claim.ticketId,
        author: actor,
        type: 'ticket.conflict',
        data: {
          field: 'status',
          kept: ticket.status,
          rejected,
          claimLost: true,
          claimNumber: ticket.claim_number,
          // Lets central check the flag itself, as the lost claim may hide the ticket from us.
          lostClaimNumber: claim.claimNumber
        }
      })
      if (!keepsOutrun(ticket.status)) {
        await tx.query(
          `UPDATE tickets SET status = 'needs-owner', reason = $2, version = version + 1,
           updated_at = $3 WHERE id = $1`,
          [claim.ticketId, OUTRUN_REASON, context.clock.now()]
        )
      }
    })
  } catch (error) {
    // A cloud runner may not write to a ticket it lost.
    console.error('Could not flag a dropped result', error)
  }
}
