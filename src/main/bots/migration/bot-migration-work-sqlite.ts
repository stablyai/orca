// Bot-scoped SQLite export and destination import for bot-work.sqlite.

import { randomUUID } from 'node:crypto'
import type SyncDatabase from '../../sqlite/sync-database'
import { rowOf as workRowOf } from '../bot-work-rows'
import type { BotWorkRow } from '../bot-work-store'

export type BotWorkMigrationImportInput = {
  rows: readonly BotWorkRow[]
  sourceBotId: string
  destinationBotId: string
  sourceHostLabel: string
  chatIdMap: Readonly<Record<string, string>>
  importedAt: number
}

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

export function exportBotWorkMigrationData(db: SyncDatabase, botId: string): BotWorkRow[] {
  return db
    .prepare('SELECT * FROM bot_work WHERE bot_id = ? ORDER BY created_at ASC, generation ASC')
    .all(botId)
    .flatMap((row) => workRowOf(row) ?? [])
}

/** Imports work links as closed historical provenance so destination never resumes source workers. */
export function importBotWorkMigrationData(
  db: SyncDatabase,
  input: BotWorkMigrationImportInput
): { importedCount: number } {
  if (input.rows.length === 0) {
    return { importedCount: 0 }
  }
  const existingIds = new Set(
    db
      .prepare(
        `SELECT id FROM bot_work WHERE bot_id = ? OR id IN (${sqlPlaceholders(input.rows.length)})`
      )
      .all(input.destinationBotId, ...input.rows.map((r) => r.rowId))
      .map((row) => String(row.id))
  )

  const insert = db.prepare(`
    INSERT OR IGNORE INTO bot_work (
      id, bot_id, source, external_id, generation, task_id, dispatch_id, host,
      asked_in_app, current, created_at, closed_at, close_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  let count = 0
  for (const row of input.rows) {
    const id = existingIds.has(row.rowId) ? randomUUID() : row.rowId
    existingIds.add(id)
    const externalId =
      row.address.source === 'chat'
        ? (input.chatIdMap[row.address.externalId] ?? row.address.externalId)
        : row.address.externalId
    const hostProvenance = row.host === 'local' ? input.sourceHostLabel : row.host
    const closedAt = row.closedAt ?? input.importedAt
    const closeReason = row.closeReason ?? 'stopped'

    insert.run(
      id,
      input.destinationBotId,
      row.address.source,
      externalId,
      row.generation,
      row.taskId,
      row.dispatchId,
      hostProvenance,
      row.askedInApp ? 1 : 0,
      0, // Never mark migrated provenance as current/active work.
      row.createdAt,
      closedAt,
      closeReason
    )
    count++
  }

  return { importedCount: count }
}
