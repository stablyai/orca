import { tableExists } from '../../opencode-usage/schema-helpers'
import Database from '../../sqlite/sync-database'
import {
  isRecord,
  keyFromCredentialRecord,
  type OpenCodeCredentialDatabaseGoKeyRead
} from '../opencode-go-key-result'

function selectCredentialKey(database: Database.Database): string | null {
  if (!tableExists(database, 'credential')) {
    return null
  }
  // Prefer active credentials, then newest entries (packages/core/src/credential.ts).
  const rows: unknown[] = database
    .prepare(
      'SELECT value FROM credential WHERE integration_id = ? ' +
        'ORDER BY active DESC, time_created DESC LIMIT 8'
    )
    .all('opencode-go')
  for (const row of rows) {
    if (!isRecord(row) || typeof row.value !== 'string') {
      continue
    }
    try {
      const key = keyFromCredentialRecord(JSON.parse(row.value), 'key')
      if (key) {
        return key
      }
    } catch {
      continue
    }
  }
  return null
}

export function readOpenCodeGoDatabaseKey(path: string): OpenCodeCredentialDatabaseGoKeyRead {
  let database: Database.Database | null = null
  try {
    database = new Database(path, { readonly: true, fileMustExist: true })
    database.pragma('query_only = ON')
    const key = selectCredentialKey(database)
    return key ? { status: 'found', key } : { status: 'missing' }
  } catch {
    return { status: 'unreadable' }
  } finally {
    database?.close()
  }
}
