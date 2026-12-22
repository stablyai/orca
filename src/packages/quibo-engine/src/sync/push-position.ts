import type { Queryable } from '../contracts'

/** Only the run that central says holds the ticket moves it, and never back to an older position. */
export async function ticketPosition(tx: Queryable, row: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(row).filter((key) => key !== 'ticket_id')
  await tx.query(
    `INSERT INTO ticket_positions AS p
     SELECT x.* FROM jsonb_populate_record(NULL::ticket_positions, $1) x
     JOIN tickets t ON t.id = x.ticket_id AND t.claim_number = x.claim_number
     ON CONFLICT (ticket_id) DO UPDATE SET
       ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}
     WHERE (EXCLUDED.claim_number, EXCLUDED.revision) > (p.claim_number, p.revision)`,
    [JSON.stringify(row)]
  )
}
