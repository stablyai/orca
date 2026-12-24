import { EngineError, type Id, type Queryable } from '../contracts'

/** Refuses anything that would start, decide or change work done outside Quibo. */
export async function refuseHeldElsewhere(db: Queryable, ticketId: Id): Promise<void> {
  const [row] = await db.query<{ number: number; held_by: string }>(
    'SELECT number, held_by FROM tickets WHERE id = $1 AND held_by IS NOT NULL',
    [ticketId]
  )
  if (row) {
    throw new EngineError(
      'forbidden',
      row.held_by === 'finished'
        ? `#${row.number} was finished outside Quibo, so nothing can be started or changed on it here`
        : `#${row.number} is worked on outside Quibo (${row.held_by}), so nothing can be started or changed on it here`
    )
  }
}
