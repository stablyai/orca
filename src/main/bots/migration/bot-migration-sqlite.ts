// Destination import and collision helpers for bot-items.sqlite; re-exports items export and work helpers.
import { randomUUID } from 'node:crypto'
import type SyncDatabase from '../../sqlite/sync-database'
import { rewriteAttachmentPathsInJsonText } from '../../native-chat/agent-session-journal/journal-bot-migration-codec'
import { hasKeptWaitingAsks } from '../bot-item-waiting-ask-keep'
import {
  exportBotItemsMigrationData,
  rewriteJsonRecordRefs,
  sqlPlaceholders,
  tableColumns,
  type BotItemsMigrationBundle,
  type RawSqliteRow
} from './bot-migration-items-export'
import {
  exportBotWorkMigrationData,
  importBotWorkMigrationData,
  type BotWorkMigrationImportInput
} from './bot-migration-work-sqlite'

export {
  exportBotItemsMigrationData,
  exportBotWorkMigrationData,
  importBotWorkMigrationData,
  type BotItemsMigrationBundle,
  type BotWorkMigrationImportInput,
  type RawSqliteRow
}

export type BotItemsMigrationImportInput = {
  bundle: BotItemsMigrationBundle
  sourceBotId: string
  destinationBotId: string
  chatIdMap: Readonly<Record<string, string>>
  automationIdMap?: Readonly<Record<string, string>>
  destinationAttachmentRoot: string
  preallocatedUidMap?: Readonly<Record<string, string>>
}

export type BotItemsMigrationImportResult = {
  itemUidMap: Record<string, string>
  itemNumberMap: Record<number, number>
  collidingItemUids: string[]
  importedCount: number
}

export function checkBotItemsMigrationCollisions(
  db: SyncDatabase,
  itemUids: readonly string[]
): { collidingItemUids: string[] } {
  const uniqueUids = [...new Set(itemUids.filter(Boolean))]
  if (uniqueUids.length === 0) {
    return { collidingItemUids: [] }
  }
  const existing = db
    .prepare(`SELECT uid FROM items WHERE uid IN (${sqlPlaceholders(uniqueUids.length)})`)
    .all(...uniqueUids)
    .map((row) => String(row.uid))
  return { collidingItemUids: existing }
}

function rewriteEventOrItemJson(jsonText: string, input: BotItemsMigrationImportInput): string {
  return rewriteJsonRecordRefs(jsonText, {
    sourceBotId: input.sourceBotId,
    destinationBotId: input.destinationBotId,
    chatIdMap: input.chatIdMap,
    sourceAttachmentRoot: input.bundle.sourceAttachmentRoot,
    destinationAttachmentRoot: input.destinationAttachmentRoot,
    rewriteAttachments: rewriteAttachmentPathsInJsonText
  })
}

/** Imports items, events, links, waiting asks, and PR watches inside one caller transaction. */
export function importBotItemsMigrationData(
  db: SyncDatabase,
  input: BotItemsMigrationImportInput
): BotItemsMigrationImportResult {
  const { bundle } = input
  const itemUidMap: Record<string, string> = {}
  const itemNumberMap: Record<number, number> = {}
  const sourceUids = bundle.items.map((item) => String(item.uid))
  const { collidingItemUids } = checkBotItemsMigrationCollisions(db, sourceUids)
  const collidingUidSet = new Set(collidingItemUids)

  const existingNumbers = new Set(
    db
      .prepare('SELECT number FROM items')
      .all()
      .map((row) => Number(row.number))
  )
  let nextNumber =
    Number(
      db.prepare('SELECT COALESCE(MAX(number), 0) AS max_num FROM items').get()?.max_num ?? 0
    ) + 1

  for (const item of bundle.items) {
    const oldUid = String(item.uid)
    const oldNum = Number(item.number)
    const preUid = input.preallocatedUidMap?.[oldUid]
    if (preUid) {
      if (checkBotItemsMigrationCollisions(db, [preUid]).collidingItemUids.length > 0) {
        throw new Error(`Destination item uid "${preUid}" collides with an existing item.`)
      }
      itemUidMap[oldUid] = preUid
    } else if (collidingUidSet.has(oldUid)) {
      itemUidMap[oldUid] = randomUUID()
    } else {
      itemUidMap[oldUid] = oldUid
    }

    if (existingNumbers.has(oldNum)) {
      while (existingNumbers.has(nextNumber)) {
        nextNumber++
      }
      itemNumberMap[oldNum] = nextNumber
      existingNumbers.add(nextNumber)
      nextNumber++
    } else {
      itemNumberMap[oldNum] = oldNum
      existingNumbers.add(oldNum)
    }
  }

  // Remap event ids cleanly onto fresh SQLite AUTOINCREMENT ids.
  const destEventCols = tableColumns(db, 'item_events').filter((col) => col !== 'id')
  const eventIdMap = new Map<number, number>()
  const eventStmt = db.prepare(
    `INSERT INTO item_events (${destEventCols.join(', ')}) VALUES (${sqlPlaceholders(destEventCols.length)})`
  )

  const pendingActionEvents: { newId: number; oldAction: number }[] = []
  for (const rawEvent of bundle.itemEvents) {
    const row = { ...rawEvent }
    const oldId = Number(row.id)
    row.item_uid = itemUidMap[String(row.item_uid)] ?? String(row.item_uid)
    // Never carry un-delivered owed mail across computers.
    if (row.mail === 'owed') {
      row.mail = 'sent'
    }
    if (typeof row.actor === 'string') {
      row.actor = rewriteEventOrItemJson(row.actor, input)
    }
    if (typeof row.data === 'string') {
      row.data = rewriteEventOrItemJson(row.data, input)
    }
    const inserted = eventStmt.run(...destEventCols.map((col) => row[col] ?? null))
    const newId = Number(inserted.lastInsertRowid)
    eventIdMap.set(oldId, newId)
    const oldAction = Number(row.action ?? oldId)
    if (oldAction !== newId) {
      pendingActionEvents.push({ newId, oldAction })
    }
  }
  const fixAction = db.prepare('UPDATE item_events SET action = ? WHERE id = ?')
  for (const entry of pendingActionEvents) {
    const mappedAction = eventIdMap.get(entry.oldAction) ?? entry.newId
    fixAction.run(mappedAction, entry.newId)
  }

  const mapEventRef = (value: unknown): number | null => {
    if (typeof value !== 'number' && typeof value !== 'bigint') {
      return null
    }
    const num = Number(value)
    return num === 0 ? 0 : (eventIdMap.get(num) ?? num)
  }

  const destItemCols = tableColumns(db, 'items')
  const itemRowCols = destItemCols.filter((col) =>
    bundle.items[0] ? Object.hasOwn(bundle.items[0], col) : true
  )
  const itemStmt = db.prepare(
    `INSERT INTO items (${itemRowCols.join(', ')}) VALUES (${sqlPlaceholders(itemRowCols.length)})`
  )
  for (const rawItem of bundle.items) {
    const row = { ...rawItem }
    const oldUid = String(row.uid)
    const oldNum = Number(row.number)
    row.uid = itemUidMap[oldUid] ?? oldUid
    row.number = itemNumberMap[oldNum] ?? oldNum
    row.owner_bot_id = input.destinationBotId
    if (typeof row.chat_id === 'string' && input.chatIdMap[row.chat_id]) {
      row.chat_id = input.chatIdMap[row.chat_id]
    }
    if (typeof row.made_by === 'string') {
      row.made_by = rewriteEventOrItemJson(row.made_by, input)
    }
    row.question_event = mapEventRef(row.question_event)
    row.wait_event = mapEventRef(row.wait_event)
    row.reassign_event = mapEventRef(row.reassign_event)
    row.last_event_id = mapEventRef(row.last_event_id) ?? 0
    row.others_last_event_id = mapEventRef(row.others_last_event_id) ?? 0

    itemStmt.run(...itemRowCols.map((col) => row[col] ?? null))
  }

  const destLinkCols = tableColumns(db, 'item_links')
  if (bundle.itemLinks.length > 0 && destLinkCols.length > 0) {
    const linkCols = destLinkCols.filter((col) => Object.hasOwn(bundle.itemLinks[0], col))
    const linkStmt = db.prepare(
      `INSERT OR IGNORE INTO item_links (${linkCols.join(', ')}) VALUES (${sqlPlaceholders(linkCols.length)})`
    )
    for (const rawLink of bundle.itemLinks) {
      const row = { ...rawLink }
      row.item_uid = itemUidMap[String(row.item_uid)] ?? String(row.item_uid)
      row.added_event = mapEventRef(row.added_event) ?? 0
      if (
        row.kind === 'automation' &&
        typeof row.ref === 'string' &&
        input.automationIdMap?.[row.ref]
      ) {
        row.ref = input.automationIdMap[row.ref]
      }
      linkStmt.run(...linkCols.map((col) => row[col] ?? null))
    }
  }

  if (bundle.itemWaitingAsks.length > 0 && hasKeptWaitingAsks(db)) {
    const askStmt = db.prepare(
      'INSERT OR IGNORE INTO item_waiting_asks (item_uid, ask, at, rules) VALUES (?, ?, ?, ?)'
    )
    for (const rawAsk of bundle.itemWaitingAsks) {
      const mappedUid = itemUidMap[String(rawAsk.item_uid)] ?? String(rawAsk.item_uid)
      const askEvent = mapEventRef(rawAsk.ask) ?? Number(rawAsk.ask ?? 0)
      const atEvent = mapEventRef(rawAsk.at) ?? Number(rawAsk.at ?? 0)
      askStmt.run(mappedUid, askEvent, atEvent, String(rawAsk.rules ?? '[]'))
    }
  }

  const destWatchCols = tableColumns(db, 'bot_pr_watches')
  if (bundle.prWatches.length > 0 && destWatchCols.length > 0) {
    const watchCols = destWatchCols.filter((col) => Object.hasOwn(bundle.prWatches[0], col))
    const watchStmt = db.prepare(
      `INSERT OR IGNORE INTO bot_pr_watches (${watchCols.join(', ')}) VALUES (${sqlPlaceholders(watchCols.length)})`
    )
    for (const rawWatch of bundle.prWatches) {
      const row = { ...rawWatch }
      row.bot_id = input.destinationBotId
      row.item_uid = itemUidMap[String(row.item_uid)] ?? String(row.item_uid)
      if (typeof row.data === 'string') {
        row.data = rewriteEventOrItemJson(row.data, input)
      }
      watchStmt.run(...watchCols.map((col) => row[col] ?? null))
    }
  }

  return {
    itemUidMap,
    itemNumberMap,
    collidingItemUids,
    importedCount: bundle.items.length
  }
}
