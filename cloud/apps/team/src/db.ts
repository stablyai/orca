import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'

export type Db = PoolClient
export class TeamError extends Error {
  status: 400 | 403 | 404 | 409 | 422
  constructor(code: string, status: TeamError['status'] = 409) {
    super(code)
    this.status = status
  }
}

export async function transaction<T>(pool: Pool, work: (db: Db) => Promise<T>, write = true) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    // One short writer at a time for the single-team pilot, including concurrent HTTP retries.
    if (write) await db.query('SELECT pg_advisory_xact_lock(16532, 401)')
    await db.query('SET LOCAL search_path TO orca_team')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

export const id = z.uuid().transform((value) => value.toLowerCase())
export const human = z.object({
  actorId: id,
  displayName: z.string().trim().min(1).max(80),
  maintainer: z.boolean().default(false)
})

export async function initialize(pool: Pool, input: unknown, options?: { freshOnly: boolean }) {
  const people = z.array(human).min(1).parse(input)
  if (
    !people.some((p) => p.maintainer) ||
    new Set(people.map((p) => p.actorId)).size !== people.length
  )
    throw new Error('Configure distinct team members and at least one maintainer')
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await transaction(pool, async (db) => {
    if (
      options?.freshOnly &&
      (await db.query("SELECT to_regnamespace('orca_team')")).rows[0].to_regnamespace
    ) {
      throw new Error('Use a new test database. This database already contains orca_team.')
    }
    await db.query(schema)
    await db.query("UPDATE actors SET active=false WHERE kind='human'")
    for (const person of people) {
      const write = await db.query(
        `INSERT INTO actors(id,name,kind,maintainer) VALUES ($1,$2,'human',$3)
        ON CONFLICT(id) DO UPDATE SET name=$2, maintainer=$3, active=true WHERE actors.kind='human'`,
        [person.actorId, person.displayName, person.maintainer]
      )
      if (!write.rowCount) throw new Error('Duplicate actor ID')
    }
  })
}

export async function once<T>(
  db: Db,
  scope: string,
  key: string,
  body: unknown,
  fn: () => Promise<T>
): Promise<T> {
  const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex')
  const [row] = (
    await db.query('SELECT digest,response FROM requests WHERE scope=$1 AND key=$2', [scope, key])
  ).rows
  if (row) {
    if (row.digest !== digest) throw new TeamError('IDEMPOTENCY_CONFLICT')
    return row.response as T
  }
  const value = await fn()
  await db.query('INSERT INTO requests(scope,key,digest,response) VALUES ($1,$2,$3,$4)', [
    scope,
    key,
    digest,
    JSON.stringify(value)
  ])
  return value
}

export async function event(db: Db, room: string, kind: string, data: object) {
  const seq: number = (
    await db.query('UPDATE rooms SET seq=seq+1 WHERE id=$1 RETURNING seq', [room])
  ).rows[0].seq
  const snapshot = kind === 'message.created' ? { ...data, seq } : data
  await db.query('INSERT INTO events(room,seq,kind,data) VALUES($1,$2,$3,$4)', [
    room,
    seq,
    kind,
    snapshot
  ])
  return seq
}

export async function visible(db: Db, room: string, user: string) {
  const result = await db.query(
    `SELECT 1 FROM members m JOIN actors a ON a.id=m.actor
    WHERE m.room=$1 AND m.actor=$2 AND m.active AND a.active AND a.kind='human'`,
    [room, user]
  )
  if (!result.rowCount) throw new TeamError('MEMBER_REMOVED', 403)
}
