import { openOpenCodeDatabaseReadonly } from '../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import { tableExists, columnExists } from '../opencode-usage/schema-helpers'
import { isSqliteAvailable } from '../sqlite/sync-database'
import { decodeMetadata, timestamp } from './database-metadata'
import type { ConversationReadings, MeasuredCall } from './measured-calls'
import { child, fields, textAt } from './usage-protobuf'

function binary(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error('Expected binary Antigravity metadata')
  }
  return value
}

export function readConversationDatabase(path: string): ConversationReadings {
  if (!isSqliteAvailable()) {
    throw new Error('SQLite is unavailable in this runtime')
  }
  const db = openOpenCodeDatabaseReadonly(path)
  try {
    db.exec('BEGIN DEFERRED')
    const calls: MeasuredCall[] = []
    let supported = false
    for (const [table, column, kind] of [
      ['steps', 'metadata', 'step'],
      ['gen_metadata', 'data', 'generation']
    ] as const) {
      if (!tableExists(db, table)) {
        continue
      }
      supported = true
      const indexed = columnExists(db, table, 'idx')
      const rows = db.prepare(
        `SELECT ${column} AS blob, ${indexed ? 'idx' : 'NULL'} AS idx
         FROM ${table} WHERE ${column} IS NOT NULL ORDER BY ${indexed ? 'idx' : 'rowid'}`
      )
      for (const row of rows.iterate()) {
        const index =
          typeof row.idx === 'number' && Number.isSafeInteger(row.idx) && row.idx >= 0
            ? row.idx
            : undefined
        const call = decodeMetadata(binary(row.blob), kind, index)
        if (call) {
          calls.push(call)
        }
      }
    }
    if (!supported) {
      throw new Error('Unrecognized Antigravity conversation schema')
    }
    if (calls.some((call) => !call.timestamp) && tableExists(db, 'trajectory_metadata_blob')) {
      for (const row of db
        .prepare('SELECT data FROM trajectory_metadata_blob WHERE data IS NOT NULL ORDER BY rowid')
        .iterate()) {
        const date = timestamp(child(fields(binary(row.data)), 2))
        if (!date) {
          continue
        }
        for (const call of calls) {
          if (!call.timestamp) {
            call.trajectoryTimestamp = date
          }
        }
        break
      }
    }
    const ancestors = new Set<string>()
    if (tableExists(db, 'parent_references') && columnExists(db, 'parent_references', 'data')) {
      for (const row of db
        .prepare('SELECT data FROM parent_references WHERE data IS NOT NULL')
        .iterate()) {
        const cascadeId = textAt(fields(binary(row.data)), 6)
        if (cascadeId) {
          ancestors.add(cascadeId)
        }
      }
    }
    db.exec('COMMIT')
    return { calls, ancestorIds: [...ancestors] }
  } finally {
    db.close()
  }
}
