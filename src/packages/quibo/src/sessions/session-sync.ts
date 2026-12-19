import { Pool } from 'pg'
import { z } from 'zod'
import { parseFactoryDsn, resolveDsn } from '../bridge/pg-dsn'
import { PgReaderError } from '../bridge/pg-reader'
import type { DsnRef } from '../hub/schema'
import {
  collapseSessionSyncChanges,
  sessionSyncChangeSchema,
  type SessionSyncChange,
  type SessionSyncRecord
} from './session-sync-state'

const QUERY_TIMEOUT_MS = 2000

// Additive and repeatable; nothing runs it unless `migrate` is called.
export const SESSION_SYNC_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS quibo_session_sync (
  project text NOT NULL,
  kind text NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  changed_at timestamptz NOT NULL,
  device_id text NOT NULL,
  PRIMARY KEY (project, kind, key)
)`

// A clock running ahead is clamped to the server's, so it cannot win every later conflict.
const UPSERT_SQL = `
INSERT INTO quibo_session_sync AS stored (project, kind, key, value, changed_at, device_id)
SELECT $1, kind, key, value, LEAST("changedAt", now()), $2
FROM jsonb_to_recordset($3::jsonb)
  AS change(kind text, key text, value jsonb, "changedAt" timestamptz)
ORDER BY kind, key
ON CONFLICT (project, kind, key) DO UPDATE
SET value = EXCLUDED.value, changed_at = EXCLUDED.changed_at, device_id = EXCLUDED.device_id
WHERE CASE WHEN stored.kind = 'ack'
  THEN EXCLUDED.value::numeric > stored.value::numeric
  ELSE (EXCLUDED.changed_at, EXCLUDED.device_id) >= (stored.changed_at, stored.device_id)
END`

const Row = z.object({
  kind: z.string(),
  key: z.string(),
  value: z.unknown(),
  changed_at: z.date(),
  device_id: z.string()
})

export type SessionSyncOptions = {
  /** Needs write access, unlike the factory reader's use of its DSN. */
  dsn: DsnRef
  env?: NodeJS.ProcessEnv
  /** The same on every machine; hub paths differ between them. */
  project: string
  deviceId: string
}

export type SessionSync = Awaited<ReturnType<typeof createSessionSync>>

export async function createSessionSync(options: SessionSyncOptions) {
  const project = z.string().min(1).parse(options.project)
  const deviceId = z.string().min(1).parse(options.deviceId)
  const pool = new Pool({
    ...parseFactoryDsn(await resolveDsn(options.dsn, options.env)),
    max: 1,
    connectionTimeoutMillis: QUERY_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    statement_timeout: QUERY_TIMEOUT_MS,
    application_name: 'quibo-sync'
  })
  // An idle client dropping would otherwise crash the host process.
  pool.on('error', () => {})

  async function query(sql: string, values: unknown[] = []): Promise<unknown[]> {
    try {
      return (await pool.query(sql, values)).rows
    } catch (error) {
      const code =
        typeof error === 'object' && error && 'code' in error ? String(error.code) : undefined
      throw new PgReaderError(code)
    }
  }

  async function pull(): Promise<SessionSyncRecord[]> {
    const rows = await query(
      `SELECT kind, key, value, changed_at, device_id FROM quibo_session_sync
       WHERE project = $1 ORDER BY kind, key`,
      [project]
    )
    return z
      .array(Row)
      .parse(rows)
      .flatMap((row) => {
        // A newer Quibo may store kinds this one cannot read; they stay untouched.
        const change = sessionSyncChangeSchema.safeParse({
          kind: row.kind,
          key: row.key,
          value: row.value,
          changedAt: row.changed_at.toISOString()
        })
        return change.success ? [{ ...change.data, deviceId: row.device_id }] : []
      })
  }

  return {
    async migrate(): Promise<void> {
      await query(SESSION_SYNC_SCHEMA_SQL)
    },
    pull,
    /** Applies the changes that are newer and returns the merged state. */
    async push(changes: SessionSyncChange[]): Promise<SessionSyncRecord[]> {
      const rows = collapseSessionSyncChanges(z.array(sessionSyncChangeSchema).parse(changes))
      if (rows.length > 0) {
        await query(UPSERT_SQL, [project, deviceId, JSON.stringify(rows)])
      }
      return pull()
    },
    close: () => pool.end()
  }
}
