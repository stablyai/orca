// Transactional destination import inside agent-session-domain.db; re-exports export & collision helpers.

import { randomUUID } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import { BOT_MIGRATION_COMPUTER_MOVED_PRESENTATION } from '../../../shared/bots/bot-migration'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import type { AgentSessionStoreRowWrites } from './journal-writer-store-row-changes'
import {
  checkBotJournalCollisions,
  decodeBundleRowsJson,
  encodeBundleRowsJson,
  exportBotJournalMigration,
  JOURNAL_BOT_MIGRATION_SESSION_TABLES,
  rewriteAttachmentPathsInJsonText,
  sqlPlaceholders,
  writableColumns,
  type JournalBotMigrationBundle,
  type JournalBotMigrationImportInput,
  type JournalBotMigrationImportResult,
  type JournalBotMigrationRow,
  type JournalBotMigrationTableName
} from './journal-bot-migration-export'
import {
  prepareMigratedSessionRecords,
  resolveMigratedWorkspaceId,
  rewriteHistoryOrigin
} from './journal-bot-migration-records'

export {
  checkBotJournalCollisions,
  decodeBundleRowsJson,
  encodeBundleRowsJson,
  exportBotJournalMigration,
  JOURNAL_BOT_MIGRATION_SESSION_TABLES,
  rewriteAttachmentPathsInJsonText,
  type JournalBotMigrationBundle,
  type JournalBotMigrationImportInput,
  type JournalBotMigrationImportResult,
  type JournalBotMigrationRow,
  type JournalBotMigrationTableName
}

/** Imports a bot's preserved journal inside one transaction without overwriting existing chats. */
export function importBotJournalMigration(
  db: Database.Database,
  input: JournalBotMigrationImportInput
): JournalBotMigrationImportResult {
  const { bundle } = input
  const allSourceSessionIds = [
    ...new Set([
      ...bundle.records.map((entry) => entry.sessionId),
      ...(bundle.tables.journal_chat_state?.map((row) => String(row.session_id)) ?? [])
    ])
  ]

  const { collidingChatIds } = checkBotJournalCollisions(db, allSourceSessionIds)
  const collidingSet = new Set(collidingChatIds)
  const existingTabs = new Set(
    db
      .prepare('SELECT tab_id FROM agent_session_tabs')
      .all()
      .map((row) => String(row.tab_id))
  )

  const chatIdMap: Record<string, string> = {}
  for (const sourceId of allSourceSessionIds) {
    const pre = input.preallocatedChatIdMap?.[sourceId]
    if (pre) {
      const collision = checkBotJournalCollisions(db, [pre]).collidingChatIds
      if (collision.length > 0) {
        throw new Error(`Destination chat id "${pre}" collides with an existing conversation.`)
      }
      chatIdMap[sourceId] = pre
    } else if (collidingSet.has(sourceId)) {
      chatIdMap[sourceId] = randomUUID()
    } else {
      chatIdMap[sourceId] = sourceId
    }
  }

  const chatStateBySourceSession = new Map<string, JournalBotMigrationRow>()
  for (const row of bundle.tables.journal_chat_state ?? []) {
    chatStateBySourceSession.set(String(row.session_id), { ...row })
  }

  const itemRowsBySourceSession = new Map<string, JournalBotMigrationRow[]>()
  for (const row of bundle.tables.journal_items ?? []) {
    const sid = String(row.session_id)
    const list = itemRowsBySourceSession.get(sid) ?? []
    list.push({ ...row })
    itemRowsBySourceSession.set(sid, list)
  }

  const existingRecordCols = writableColumns(db, 'agent_session_records')
  if (!existingRecordCols.includes('session_id') || !existingRecordCols.includes('record_json')) {
    throw new Error('Destination agent_session_records table is unavailable.')
  }

  const { importedRecordJsons, pendingNotices } = prepareMigratedSessionRecords(
    input,
    chatIdMap,
    chatStateBySourceSession,
    itemRowsBySourceSession
  )

  const insertRecord = db.prepare(
    'INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
  )
  for (const row of importedRecordJsons) {
    insertRecord.run(row.sessionId, row.json)
  }

  let nextTabPos =
    Number(
      db.prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM agent_session_tabs').get()
        ?.max_pos ?? -1
    ) + 1
  let tabsChanged = false
  const importedBackground: string[] = []

  for (const table of JOURNAL_BOT_MIGRATION_SESSION_TABLES) {
    const sourceRows =
      table === 'journal_chat_state'
        ? [...chatStateBySourceSession.values()]
        : (bundle.tables[table] ?? [])
    if (sourceRows.length === 0) {
      continue
    }
    const destCols = writableColumns(db, table)
    if (destCols.length === 0) {
      continue
    }
    const stmtByColKey = new Map<string, ReturnType<typeof db.prepare>>()

    for (const rawRow of sourceRows) {
      const row = { ...rawRow }
      const origSid = String(row.session_id)
      row.session_id = chatIdMap[origSid] ?? origSid

      if (table === 'agent_session_tabs') {
        let tabId = String(row.tab_id)
        if (existingTabs.has(tabId)) {
          tabId = randomUUID()
          row.tab_id = tabId
        }
        existingTabs.add(tabId)
        row.position = nextTabPos++
        tabsChanged = true
      } else if (table === 'agent_session_background') {
        importedBackground.push(String(row.session_id))
        tabsChanged = true
      } else if (table === 'journal_chat_state') {
        const prevLoc = String(row.workspace_id ?? '')
        row.workspace_id = resolveMigratedWorkspaceId(
          prevLoc,
          input.sourceHomeFolderWorkspaceId,
          input.destinationHomeFolderWorkspaceId,
          input.workspaceIdMap
        ).workspaceId
        row.derived_turn_item_id = null
        if (typeof row.history_origin_json === 'string') {
          row.history_origin_json = rewriteHistoryOrigin(row.history_origin_json, chatIdMap)
        }
      } else if (table === 'journal_items') {
        row.execution_owner = null
        if (typeof row.payload_json === 'string') {
          row.payload_json = rewriteAttachmentPathsInJsonText(
            row.payload_json,
            bundle.sourceAttachmentRoot,
            input.destinationAttachmentRoot
          )
        }
      } else if (table === 'journal_submission_attempts' && typeof row.payload_json === 'string') {
        row.payload_json = rewriteAttachmentPathsInJsonText(
          row.payload_json,
          bundle.sourceAttachmentRoot,
          input.destinationAttachmentRoot
        )
      }

      // Per-row columns preserve SQLite DEFAULT values for omitted synthetic fields.
      const rowCols = destCols.filter((col) => Object.hasOwn(row, col) && row[col] !== undefined)
      if (rowCols.length === 0) {
        continue
      }
      const colKey = rowCols.join(',')
      let insertStmt = stmtByColKey.get(colKey)
      if (!insertStmt) {
        insertStmt = db.prepare(
          `INSERT INTO ${table} (${rowCols.join(', ')}) VALUES (${sqlPlaceholders(rowCols.length)})`
        )
        stmtByColKey.set(colKey, insertStmt)
      }
      insertStmt.run(...rowCols.map((col) => row[col] ?? null))
    }
  }

  if (pendingNotices.length > 0) {
    const writeNotices = (): void => {
      for (const notice of pendingNotices) {
        writeJournalDomainCurrentItem(
          db,
          { sessionId: notice.sessionId, epoch: notice.epoch },
          {
            item: {
              itemId: notice.itemId,
              revision: 1,
              sequence: notice.sequence,
              observedAt: input.movedAt,
              body: {
                kind: 'status',
                presentation: BOT_MIGRATION_COMPUTER_MOVED_PRESENTATION,
                text: notice.text
              }
            },
            hidden: false,
            ownerFence: notice.ownerFence,
            writtenSequence: notice.sequence
          }
        )
      }
    }
    if (db.isTransaction) {
      writeNotices()
    } else {
      runJournalTransaction(db, writeNotices)
    }
  }

  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'journal_prompt_backfill'"
      )
      .get()
  ) {
    const upsertBackfill = db.prepare(
      'INSERT OR IGNORE INTO journal_prompt_backfill (session_id, done) VALUES (?, 0)'
    )
    for (const row of importedRecordJsons) {
      upsertBackfill.run(row.sessionId)
    }
  }

  let sessionTabsWrite: AgentSessionStoreRowWrites['sessionTabs'] = null
  if (tabsChanged) {
    const allTabs = db
      .prepare('SELECT tab_id, session_id FROM agent_session_tabs ORDER BY position')
      .all()
      .map((row) => ({ tabId: String(row.tab_id), sessionId: String(row.session_id) }))
    sessionTabsWrite = {
      recorded: true,
      tabs: allTabs,
      background: importedBackground.length > 0 ? { add: importedBackground, remove: [] } : null,
      backgroundBackfilled: false
    }
  }

  return {
    chatIdMap,
    collidingChatIds,
    importedSessionIds: importedRecordJsons.map((entry) => entry.sessionId),
    writes: {
      records: {
        upsert: importedRecordJsons.map(({ sessionId, json }) => [sessionId, json]),
        remove: []
      },
      operations: { upsert: [], remove: [] },
      retiredClaimKeys: null,
      sessionTabs: sessionTabsWrite
    }
  }
}

export function readBotJournalMigration(
  db: Database.Database,
  operation:
    | { kind: 'bot-migration-export'; sessionIds: readonly string[]; sourceAttachmentRoot: string }
    | { kind: 'bot-migration-collisions'; sessionIds: readonly string[] }
):
  | { kind: 'bot-migration-export'; bundle: JournalBotMigrationBundle }
  | { kind: 'bot-migration-collisions'; collidingChatIds: string[] } {
  return operation.kind === 'bot-migration-export'
    ? {
        kind: 'bot-migration-export',
        bundle: exportBotJournalMigration(db, operation.sessionIds, operation.sourceAttachmentRoot)
      }
    : {
        kind: 'bot-migration-collisions',
        ...checkBotJournalCollisions(db, operation.sessionIds)
      }
}
