import { openOpenCodeDatabaseReadonly } from '../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import { tableExists, columnExists } from '../opencode-usage/schema-helpers'
import { isSqliteAvailable } from '../sqlite/sync-database'
import { decodeCalls, type MeasuredCall } from './measured-calls'

export function readConversationDatabase(path: string, fallback: string): MeasuredCall[] {
  if (!isSqliteAvailable()) {
    throw new Error('SQLite is unavailable in this runtime')
  }
  const db = openOpenCodeDatabaseReadonly(path)
  try {
    db.exec('BEGIN DEFERRED')
    const calls: MeasuredCall[] = []
    for (const [table, column] of [
      ['steps', 'metadata'],
      ['gen_metadata', 'data']
    ] as const) {
      if (!tableExists(db, table) || !columnExists(db, table, column)) {
        continue
      }
      const generation = table === 'gen_metadata'
      const index = table === 'steps' && columnExists(db, table, 'idx') ? 'idx' : 'NULL'
      const rows = db.prepare(
        `SELECT ${column} AS blob, ${index} AS stepIndex FROM ${table} WHERE ${column} IS NOT NULL ORDER BY rowid`
      )
      for (const row of rows.iterate()) {
        if (!(row.blob instanceof Uint8Array)) {
          throw new Error('Expected binary Antigravity metadata')
        }
        const stepIndex =
          typeof row.stepIndex === 'number' &&
          Number.isSafeInteger(row.stepIndex) &&
          row.stepIndex >= 0
            ? row.stepIndex
            : undefined
        for (const call of decodeCalls(row.blob, generation, fallback, stepIndex)) {
          calls.push(call)
        }
      }
    }
    db.exec('COMMIT')
    return calls
  } finally {
    db.close()
  }
}
