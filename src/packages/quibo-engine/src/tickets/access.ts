import { EngineError, type Actor, type Id, type Queryable, type Role } from '../contracts'

const WRITERS: readonly Role[] = ['owner', 'admin', 'member']

export function forbid(message: string): never {
  throw new EngineError('forbidden', message)
}

export function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new EngineError('invalid', `${field} is required`)
  }
  return value
}

// Postgres rejects NUL with an opaque error, so refuse control characters up front.
export function requireSingleLine(value: string, field: string): void {
  if (/\p{Cc}/u.test(value)) {
    throw new EngineError('invalid', `${field} cannot contain control characters, tabs or newlines`)
  }
}

const BODY_CONTROLS = /[^\P{Cc}\t\n\r]/u

/** Agent output is cleaned, not refused: a person cannot retype it. */
export function stripControls(value: string): string {
  return value.replace(new RegExp(BODY_CONTROLS, 'gu'), '')
}

export function requireMultiLine(value: string, field: string): void {
  if (BODY_CONTROLS.test(value)) {
    throw new EngineError(
      'invalid',
      `${field} cannot contain control characters other than tabs and newlines`
    )
  }
}

/** A cloud runner's tickets are the ones its machine holds a live claim on. */
async function holdsClaim(db: Queryable, actor: Actor, ticketId: Id, now: Date): Promise<boolean> {
  const rows = await db.query(
    'SELECT 1 FROM claims WHERE ticket_id = $1 AND machine_id = $2 AND expires_at > $3',
    [ticketId, actor.machineId, now]
  )
  return rows.length > 0
}

export async function requireRead(
  db: Queryable,
  actor: Actor,
  ticketId: Id,
  now: Date
): Promise<void> {
  if (actor.role === 'cloud-runner' && !(await holdsClaim(db, actor, ticketId, now))) {
    forbid('A cloud runner only sees its own tickets')
  }
}

export async function requireWrite(
  db: Queryable,
  actor: Actor,
  ticketId: Id,
  now: Date
): Promise<void> {
  if (!WRITERS.includes(actor.role) && actor.role !== 'cloud-runner') {
    forbid(`A ${actor.role} cannot change tickets`)
  }
  await requireRead(db, actor, ticketId, now)
}

export function requireCreate(actor: Actor): void {
  if (!WRITERS.includes(actor.role)) {
    forbid(`A ${actor.role} cannot create tickets`)
  }
}

export function requireManager(actor: Actor): void {
  const manager = actor.role === 'owner' || actor.role === 'admin'
  // Agents and the machines that run them inherit a person's role but must not widen it.
  if (!manager || (actor.kind !== 'person' && actor.kind !== 'engine')) {
    forbid('Only an owner or admin can manage members and projects')
  }
}

/** Whether central accepts what an engine on this machine records about any ticket, held or not. */
export async function mayRecordForTickets(db: Queryable, machineId: Id | null): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM machines JOIN members ON members.id = machines.owner_id
     WHERE machines.id = $1 AND members.role IN ('viewer', 'cloud-runner')`,
    [machineId]
  )
  return rows.length === 0
}
