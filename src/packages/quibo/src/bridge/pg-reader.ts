import { Pool } from 'pg'
import { z } from 'zod'
import type { DsnRef } from '../hub/schema'
import { parseFactoryDsn, resolveDsn } from './pg-dsn'

const QUERY_TIMEOUT_MS = 2000
const MAX_CONNECTIONS = 3

const Timestamp = z.date().transform((value) => value.toISOString())
const Id = z.coerce.number()

const TicketRow = z.object({
  id: z.string(),
  phase: z.string().nullable(),
  title: z.string().nullable(),
  flow: z.string().nullable(),
  body: z.unknown(),
  updated_at: Timestamp
})
const MessageRow = z.object({
  id: Id,
  sender: z.string(),
  recipient: z.string(),
  // send_message takes ticket as optional.
  ticket: z.string().nullable(),
  text: z.string(),
  urgent: z.boolean(),
  created_at: Timestamp,
  read_at: Timestamp.nullable(),
  reply_to: z.string().nullish(),
  notified_at: z.string().nullish()
})
const EventRow = z.object({
  id: Id,
  ts: z.string().nullable(),
  ticket_id: z.string().nullable(),
  kind: z.string().nullable(),
  cmd: z.string().nullable(),
  by: z.string().nullable(),
  body: z.unknown(),
  inserted_at: Timestamp
})

export type FactoryTicketRow = z.output<typeof TicketRow>
export type FactoryMessageRow = z.output<typeof MessageRow>
export type FactoryEventRow = z.output<typeof EventRow>

export class PgReaderError extends Error {
  // Only the driver's code is kept: its message can quote connection details.
  constructor(readonly code: string | undefined) {
    super(`Factory database query failed${code ? ` (${code})` : ''}`)
    this.name = 'PgReaderError'
  }
}

export type PgReaderOptions = {
  /** Where the project keeps its DSN. */
  dsn: DsnRef
  env?: NodeJS.ProcessEnv
}

function clampLimit(limit: number): number {
  return Math.min(Math.max(Math.trunc(limit) || 1, 1), 1000)
}

export type PgReader = Awaited<ReturnType<typeof createPgReader>>

export async function createPgReader(options: PgReaderOptions) {
  const connection = parseFactoryDsn(await resolveDsn(options.dsn, options.env))
  const pool = new Pool({
    ...connection,
    max: MAX_CONNECTIONS,
    connectionTimeoutMillis: QUERY_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    statement_timeout: QUERY_TIMEOUT_MS,
    // The server refuses writes on these sessions, whatever SQL reaches it.
    options: '-c default_transaction_read_only=on',
    application_name: 'quibo-read'
  })
  // An idle client dropping would otherwise crash the host process.
  pool.on('error', () => {})

  async function select<Schema extends z.ZodType>(
    schema: Schema,
    sql: string,
    values: unknown[]
  ): Promise<z.output<Schema>[]> {
    try {
      const { rows } = await pool.query(sql, values)
      return z.array(schema).parse(rows)
    } catch (error) {
      const code =
        typeof error === 'object' && error && 'code' in error ? String(error.code) : undefined
      throw new PgReaderError(code)
    }
  }

  return {
    /** For a LISTEN session on the same database; holds the password. */
    connection,
    tickets: (limit = 200) =>
      select(
        TicketRow,
        `SELECT id, phase, title, flow, body, updated_at FROM tickets
         ORDER BY updated_at DESC LIMIT $1`,
        [clampLimit(limit)]
      ),
    ticketStates: (ids: string[]) =>
      select(
        TicketRow.pick({ id: true, phase: true, updated_at: true }),
        'SELECT id, phase, updated_at FROM tickets WHERE upper(id) = ANY($1::text[])',
        [ids.map((id) => id.toUpperCase())]
      ),
    messages: (query: { recipient?: string; ticket?: string; limit?: number } = {}) =>
      select(
        MessageRow,
        `SELECT id, sender, recipient, ticket, text, urgent, created_at, read_at,
          to_jsonb(messages) ->> 'reply_to' AS reply_to,
          to_jsonb(messages) ->> 'notified_at' AS notified_at
        FROM messages
         WHERE ($1::text IS NULL OR recipient = $1) AND ($2::text IS NULL OR ticket = $2)
         ORDER BY id DESC LIMIT $3`,
        [query.recipient ?? null, query.ticket ?? null, clampLimit(query.limit ?? 100)]
      ),
    events: (query: { ticketId?: string; afterId?: number; limit?: number } = {}) =>
      select(
        EventRow,
        `SELECT id, ts, ticket_id, kind, cmd, "by", body, inserted_at FROM events
         WHERE ($1::text IS NULL OR ticket_id = $1) AND id > $2
         ORDER BY id DESC LIMIT $3`,
        [query.ticketId ?? null, query.afterId ?? 0, clampLimit(query.limit ?? 100)]
      ),
    close: () => pool.end()
  }
}
