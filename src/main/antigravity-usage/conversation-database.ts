import Database from '../sqlite/sync-database'
import { decodeMetadata, type Reading } from './database-metadata'
import { fields, textAt } from './usage-protobuf'

function binary(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error('Expected binary Antigravity metadata')
  }
  return value
}

export type Conversation = { readings: Reading[]; ancestorIds: string[] }

export function readConversationDatabase(path: string): Conversation {
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 1500 })
  try {
    db.exec('PRAGMA query_only = ON; BEGIN DEFERRED')
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name)
    )
    if (!tables.has('steps') && !tables.has('gen_metadata')) {
      throw new Error('Unrecognized Antigravity conversation schema')
    }
    const readings: Reading[] = []
    for (const [table, column, kind] of [
      ['steps', 'metadata', 'step'],
      ['gen_metadata', 'data', 'generation']
    ] as const) {
      if (!tables.has(table)) {
        continue
      }
      const rows = db.prepare(`SELECT ${column} AS blob FROM ${table} WHERE ${column} IS NOT NULL`)
      for (const row of rows.iterate()) {
        for (const reading of decodeMetadata(binary(row.blob), kind)) {
          readings.push(reading)
        }
      }
    }
    const ancestorIds: string[] = []
    if (tables.has('parent_references')) {
      const rows = db.prepare('SELECT data FROM parent_references WHERE data IS NOT NULL')
      for (const row of rows.iterate()) {
        const id = textAt(fields(binary(row.data)), 6)
        if (id) {
          ancestorIds.push(id)
        }
      }
    }
    db.exec('COMMIT')
    return { readings, ancestorIds }
  } finally {
    db.close()
  }
}
