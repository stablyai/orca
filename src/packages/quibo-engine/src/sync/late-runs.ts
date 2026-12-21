import { randomUUID } from 'node:crypto'
import type { Actor, Queryable } from '../contracts'
import { OUTRUN_KEEPS, OUTRUN_REASON } from './dropped-result'
import type { RecordTable } from './push-records'
import type { Row } from './sync-row'
import { signedAuthor } from './signed-author'

export type Change = {
  id: number
  change_id: string
  table_name:
    | 'tickets'
    | 'messages'
    | 'events'
    | 'goals'
    | 'milestones'
    | 'milestone_tickets'
    | RecordTable
  old_row: Row | null
  new_row: Row
}

export const isClaimLost = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && 'claimLost' in data && Boolean(data.claimLost)

type OutrunFlag = { ticketId: string; author: Actor; lost: number; rejected: unknown }

const machineOf = (author: unknown): string | null =>
  typeof author === 'object' &&
  author !== null &&
  'machineId' in author &&
  typeof author.machineId === 'string'
    ? author.machineId
    : null

/** What a run outrun by another machine tried to write: its flag, or else its own result. */
function outrunFlags(changes: Change[]): OutrunFlag[] {
  const flags = new Map<string, OutrunFlag>()
  for (const { table_name: table, new_row: event } of changes) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a claim-lost flag's data is an object
    const data = (table === 'events' && isClaimLost(event.data) ? event.data : {}) as Row
    if (event.type === 'ticket.conflict' && typeof data.lostClaimNumber === 'number') {
      flags.set(String(event.ticket_id), {
        ticketId: String(event.ticket_id),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: events.author is a NOT NULL Actor
        author: event.author as Actor,
        lost: data.lostClaimNumber,
        rejected: data.rejected
      })
    }
  }
  const runs = runsIn(changes)
  for (const { table_name: table, old_row: before, new_row: after } of changes) {
    const ticketId = String(after.id)
    const run = table === 'tickets' && before ? runs.get(ticketId) : undefined
    if (run && !flags.has(ticketId) && before?.status !== after.status) {
      flags.set(ticketId, {
        ticketId,
        author: run.author,
        lost: Number(after.claim_number),
        rejected: after.status
      })
    }
  }
  return [...flags.values()]
}

/** Central checks the takeover itself: the lost claim hides the ticket from a cloud runner. */
export async function flagOutrunRuns(tx: Queryable, changes: Change[]): Promise<void> {
  for (const flag of outrunFlags(changes)) {
    const author = await signedAuthor(tx, flag.author)
    await tx.query('SELECT quibo_flag_outrun($1, $2, $3, $4, $5, $6, $7, $8)', [
      flag.ticketId,
      randomUUID(),
      JSON.stringify(author),
      machineOf(author),
      flag.lost,
      String(flag.rejected),
      OUTRUN_REASON,
      OUTRUN_KEEPS
    ])
  }
}

/** Recovery requeued the ticket under `machineId`'s run while it was offline, and nobody claimed it since. */
export async function requeuedUnderRun(
  tx: Queryable,
  ticketId: string,
  current: Row,
  machineId: string
): Promise<boolean> {
  if (current.status !== 'open' && current.status !== 'waiting') {
    return false
  }
  const [released] = await tx.query<{ data: Row; mine: boolean | null; held: boolean }>(
    `SELECT data, quibo_is_database_owner() OR quibo_owns_machine($3) AS mine,
       EXISTS (SELECT 1 FROM claims WHERE ticket_id = $1) AS held
     FROM events WHERE ticket_id = $1 AND type = 'claim.released' AND data->>'claimNumber' = $2
     ORDER BY sequence DESC LIMIT 1`,
    [ticketId, String(current.claim_number), machineId]
  )
  return (
    released !== undefined &&
    !released.held &&
    Boolean(released.mine) &&
    released.data.lapsed === true &&
    released.data.machineId === machineId
  )
}

/** The machine whose run wrote each ticket in this change, read from its own update event. */
export function runsIn(changes: Change[]): Map<string, { machineId: string; author: Actor }> {
  const runs = new Map<string, { machineId: string; author: Actor }>()
  for (const { table_name: table, new_row: event } of changes) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: events.author is a NOT NULL Actor
    const author = event.author as Actor
    const machineId = machineOf(author)
    if (
      table === 'events' &&
      event.type === 'ticket.updated' &&
      author.kind === 'engine' &&
      machineId
    ) {
      runs.set(String(event.ticket_id), { machineId, author })
    }
  }
  return runs
}
