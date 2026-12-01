import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { isOpenBotItemStatus, type BotItemStatus } from '../../shared/bots/bot-items'
import { botFileLinkAncestorLookupKeys } from '../workspaces/cleanup/workspace-cleanup-bot-path-containment'
import { statusOf, text } from './bot-items-rows'

export type BotItemFileLinkCache = {
  version: string
  byCanonicalAncestor: Map<string, Set<string>>
  byPosixAncestor: Map<string, Set<string>>
}

/** Streams open and owed-mail item UIDs directly from partial indexes with no UNION temp B-tree. */
export function* iterateActiveBotItemUids(db: SyncDatabase): Generator<string> {
  const seen = new Set<string>()
  for (const row of db
    .prepare(`SELECT uid FROM items WHERE status NOT IN ('done', 'canceled')`)
    .iterate()) {
    const uid = text(row, 'uid')
    seen.add(uid)
    yield uid
  }
  for (const row of db.prepare(`SELECT item_uid FROM item_events WHERE mail = 'owed'`).iterate()) {
    const uid = text(row, 'item_uid')
    if (!seen.has(uid)) {
      seen.add(uid)
      yield uid
    }
  }
}

/** Filters candidate UIDs to those currently open or owing mail using PK + owed partial index. */
export function filterActiveBotItemUids(db: SyncDatabase, uids: readonly string[]): Set<string> {
  const active = new Set<string>()
  if (uids.length === 0) {
    return active
  }
  const rows = db
    .prepare(
      `SELECT i.uid FROM items i
        WHERE i.uid IN (SELECT value FROM json_each(?))
          AND (
            i.status NOT IN ('done', 'canceled')
            OR EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed')
          )`
    )
    .all(JSON.stringify(uids))
  for (const row of rows) {
    active.add(text(row, 'uid'))
  }
  return active
}

/** True only when a closed file-linked item just gained its first owed-mail event (O(1) seek via idx_item_events_mail_owed_item). */
export function closedFileItemGainedFirstOwedMail(
  db: SyncDatabase,
  uid: string,
  newEventId: number
): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM items i
        WHERE i.uid = ? AND i.status IN ('done', 'canceled')
          AND EXISTS (SELECT 1 FROM item_links l WHERE l.item_uid = i.uid AND l.kind = 'file')
          AND NOT EXISTS (
            SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed' AND e.id != ?
          )
        LIMIT 1`
    )
    .get(uid, newEventId)
  return row !== undefined
}

/** True only when flipping status between open and closed on a file-linked item with no owed mail changes file-cache membership. */
export function statusFlipAffectsFileCache(
  db: SyncDatabase,
  uid: string,
  nextStatus: BotItemStatus
): boolean {
  const row = db
    .prepare(
      `SELECT i.status FROM items i
        WHERE i.uid = ?
          AND EXISTS (SELECT 1 FROM item_links l WHERE l.item_uid = i.uid AND l.kind = 'file')
          AND NOT EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed')
        LIMIT 1`
    )
    .get(uid)
  if (!row) {
    return false
  }
  return isOpenBotItemStatus(statusOf(row.status)) !== isOpenBotItemStatus(nextStatus)
}

/** True only when marking these events sent leaves a closed file-linked item with zero remaining owed events. */
export function closedFileItemLostLastOwedMail(db: SyncDatabase, eventIdsJson: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM item_events e
         JOIN items i ON i.uid = e.item_uid
        WHERE e.id IN (SELECT value FROM json_each(?))
          AND i.status IN ('done', 'canceled')
          AND EXISTS (SELECT 1 FROM item_links l WHERE l.item_uid = i.uid AND l.kind = 'file')
          AND NOT EXISTS (SELECT 1 FROM item_events o WHERE o.item_uid = i.uid AND o.mail = 'owed')
        LIMIT 1`
    )
    .get(eventIdsJson)
  return row !== undefined
}

function addUid(map: Map<string, Set<string>>, key: string, uid: string): void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(uid)
}

function readOpenOrOwedFileLinks(db: SyncDatabase): SqliteRow[] {
  // Lockstep both streams so work stays O(min(|fileLinks|, |openOrOwed|)) with no fixed cliff.
  const fileIter = db.prepare(`SELECT item_uid, ref FROM item_links WHERE kind = 'file'`).iterate()
  const activeIter = iterateActiveBotItemUids(db)
  const fileRows: SqliteRow[] = []
  const activeUids: string[] = []
  let winner: 'file' | 'active'
  try {
    for (;;) {
      const f = fileIter.next()
      if (f.done) {
        winner = 'file'
        break
      }
      fileRows.push(f.value)
      const a = activeIter.next()
      if (a.done) {
        winner = 'active'
        break
      }
      activeUids.push(a.value)
    }
  } finally {
    fileIter.return?.()
    activeIter.return(undefined)
  }
  if (winner === 'file') {
    if (fileRows.length === 0) {
      return []
    }
    const activeSet = filterActiveBotItemUids(db, [
      ...new Set(fileRows.map((row) => text(row, 'item_uid')))
    ])
    return fileRows.filter((row) => activeSet.has(text(row, 'item_uid')))
  }
  if (activeUids.length === 0) {
    return []
  }
  return db
    .prepare(
      `SELECT item_uid, ref FROM item_links
        WHERE kind = 'file' AND item_uid IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(activeUids))
}

export function resolveBotItemFileLinkCache(
  db: SyncDatabase,
  cacheRef: { current: BotItemFileLinkCache | null },
  localFileLinkVersion: number
): BotItemFileLinkCache {
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  const version = `${dataVersion}:${localFileLinkVersion}`
  if (cacheRef.current?.version === version) {
    return cacheRef.current
  }
  const byCanonicalAncestor = new Map<string, Set<string>>()
  const byPosixAncestor = new Map<string, Set<string>>()
  for (const row of readOpenOrOwedFileLinks(db)) {
    const uid = text(row, 'item_uid')
    const ref = text(row, 'ref')
    const { canonicalAncestors, isPosixRaw } = botFileLinkAncestorLookupKeys(ref)
    for (const ancestor of canonicalAncestors) {
      addUid(byCanonicalAncestor, ancestor, uid)
      if (isPosixRaw) {
        addUid(byPosixAncestor, ancestor, uid)
      }
    }
  }
  const next: BotItemFileLinkCache = { version, byCanonicalAncestor, byPosixAncestor }
  cacheRef.current = next
  return next
}
