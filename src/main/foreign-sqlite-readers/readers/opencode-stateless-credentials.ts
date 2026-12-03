import { lstatSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import SyncDatabase from '../../sqlite/sync-database'
import {
  openCodeAccountId,
  openCodePlainKey,
  type OpenCodeStatelessCredentialQuery,
  type OpenCodeStatelessCredentialResult
} from '../opencode-stateless-credential-result'

const identityColumns = 'id, integration_id AS integrationID, time_updated AS revision'
// OpenCode 2.3.2 selects the last row in its ascending credential listing, including legacy rows.
const activeOrder = 'active DESC, time_created DESC, id DESC'

function readDatabase<T>(path: string | null, read: (database: SyncDatabase) => T): T | null {
  if (!path) {
    return null
  }
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  if (!file) {
    return null
  }
  if (!file.isFile()) {
    throw new Error('OpenCode credentials require a regular database file')
  }
  const wal = lstatSync(`${path}-wal`, { throwIfNoEntry: false })
  const shm = lstatSync(`${path}-shm`, { throwIfNoEntry: false })
  if ((wal || shm) && !(wal?.isFile() && shm?.isFile())) {
    throw new Error('OpenCode credential database has incomplete WAL state')
  }
  const source = pathToFileURL(path)
  // A clean WAL-mode file needs immutable mode to avoid creating sidecars. Refuse a racing writer.
  if (!wal) {
    source.searchParams.set('immutable', '1')
  }
  const database = new SyncDatabase(source, { readonly: true })
  try {
    database.pragma('query_only = ON')
    const result = read(database)
    if (!wal) {
      const current = lstatSync(path, { throwIfNoEntry: false, bigint: true })
      if (
        current?.ino !== file.ino ||
        current.dev !== file.dev ||
        current.size !== file.size ||
        current.mtimeNs !== file.mtimeNs ||
        current.ctimeNs !== file.ctimeNs ||
        lstatSync(`${path}-wal`, { throwIfNoEntry: false }) ||
        lstatSync(`${path}-journal`, { throwIfNoEntry: false })
      ) {
        throw new Error('OpenCode credential database changed during the read')
      }
    }
    return result
  } finally {
    database.close()
  }
}

function readOpenCodeStatelessAccountIds(path: string | null, integrations: readonly string[]) {
  return (
    readDatabase(path, (database) =>
      z.array(openCodeAccountId).parse(
        database
          .prepare(
            `SELECT ${identityColumns} FROM (
               SELECT id, integration_id, time_updated,
                      row_number() OVER (PARTITION BY integration_id ORDER BY ${activeOrder}) AS rank
               FROM credential WHERE integration_id IN (${integrations.map(() => '?').join(', ')})
             ) WHERE rank = 1 ORDER BY integration_id`
          )
          .all(...integrations)
      )
    ) ?? []
  )
}

function readOpenCodeStatelessCredential(path: string | null, provider: string) {
  return readDatabase(path, (database) => {
    const row = database
      .prepare(
        `SELECT ${identityColumns}, CASE WHEN length(value) <= 65536 THEN value END AS value
         FROM credential WHERE integration_id = ? ORDER BY ${activeOrder} LIMIT 1`
      )
      .get(provider)
    if (!row) {
      return null
    }
    const identity = openCodeAccountId.parse(row)
    let value: unknown
    try {
      value = typeof row.value === 'string' ? JSON.parse(row.value) : undefined
    } catch {
      value = undefined
    }
    const parsed = openCodePlainKey.safeParse(value)
    return { identity, value: parsed.success ? parsed.data : null }
  })
}

export function readOpenCodeStatelessAccount({
  dbPath,
  select
}: OpenCodeStatelessCredentialQuery): OpenCodeStatelessCredentialResult {
  return select.kind === 'accountIds'
    ? { kind: 'accountIds', ids: readOpenCodeStatelessAccountIds(dbPath, select.integrations) }
    : { kind: 'credential', active: readOpenCodeStatelessCredential(dbPath, select.integrationID) }
}
