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

const FILE_LINK_BRANCH_LIMIT = 256

/** True only when a closed file-linked item just gained its first owed-mail event (changes file-cache membership). */
export function closedFileItemGainedFirstOwedMail(db: SyncDatabase, uid: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM items i
        WHERE i.uid = ? AND i.status IN ('done', 'canceled')
          AND EXISTS (SELECT 1 FROM item_links l WHERE l.item_uid = i.uid AND l.kind = 'file')
          AND (SELECT COUNT(*) FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed') = 1
        LIMIT 1`
    )
    .get(uid)
  return row !== undefined
}

/** True only when flipping status between open and closed on a file-linked item changes file-cache membership. */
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
  // Probe both sides (<256) so neither 100k closed file links nor 100k unrelated open items trigger a broad scan.
  const fileProbe = db
    .prepare(`SELECT item_uid, ref FROM item_links WHERE kind = 'file' LIMIT ?`)
    .all(FILE_LINK_BRANCH_LIMIT)
  if (fileProbe.length === 0) {
    return []
  }
  if (fileProbe.length < FILE_LINK_BRANCH_LIMIT) {
    const uids = [...new Set(fileProbe.map((row) => text(row, 'item_uid')))]
    const activeRows = db
      .prepare(
        `SELECT i.uid FROM items i
          WHERE i.uid IN (SELECT value FROM json_each(?))
            AND (
              i.status NOT IN ('done', 'canceled')
              OR EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed')
            )`
      )
      .all(JSON.stringify(uids))
    const activeSet = new Set(activeRows.map((row) => text(row, 'uid')))
    return fileProbe.filter((row) => activeSet.has(text(row, 'item_uid')))
  }
  const openProbe = db
    .prepare(`SELECT uid FROM items WHERE status NOT IN ('done', 'canceled') LIMIT ?`)
    .all(FILE_LINK_BRANCH_LIMIT)
  if (openProbe.length < FILE_LINK_BRANCH_LIMIT) {
    return db
      .prepare(
        `WITH open_or_owed AS (
           SELECT uid FROM items WHERE status NOT IN ('done', 'canceled')
           UNION
           SELECT item_uid AS uid FROM item_events WHERE mail = 'owed'
         )
         SELECT l.item_uid, l.ref
           FROM open_or_owed o
           CROSS JOIN item_links l
          WHERE l.item_uid = o.uid AND l.kind = 'file'`
      )
      .all()
  }
  return db
    .prepare(
      `SELECT l.item_uid, l.ref
         FROM item_links l
        WHERE l.kind = 'file'
          AND (
            EXISTS (SELECT 1 FROM items i WHERE i.uid = l.item_uid AND i.status NOT IN ('done', 'canceled'))
            OR EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = l.item_uid AND e.mail = 'owed')
          )`
    )
    .all()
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
