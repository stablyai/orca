import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { BotItemLinkKind, BotItemStatus } from '../../shared/bots/bot-items'
import {
  botFileLinkAncestorLookupKeys,
  botWorktreePathLookupKeys
} from '../workspaces/cleanup/workspace-cleanup-bot-path-containment'
import { integer, linkRecordOf, statusOf, text } from './bot-items-rows'

export type BotItemCleanupRef = {
  uid: string
  status: BotItemStatus
  hasOwedMail: boolean
  links: { kind: BotItemLinkKind; ref: string }[]
}

export type BotItemCleanupRefFilter = {
  itemUids?: readonly string[]
  dispatchRefs?: readonly string[]
  prNumbers?: readonly number[]
  urlRefs?: readonly string[]
  automationRefs?: readonly string[]
  worktreePaths?: readonly string[]
}

export type BotItemFileLinkCache = {
  version: string
  byCanonicalAncestor: Map<string, Set<string>>
  byPosixAncestor: Map<string, Set<string>>
}

const SPARSE_FILE_LINK_THRESHOLD = 64

export function itemHasFileLink(db: SyncDatabase, uid: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM item_links WHERE item_uid = ? AND kind = 'file' LIMIT 1`).get(uid) !==
    undefined
  )
}

export function owedEventsTouchFileItem(db: SyncDatabase, eventIdsJson: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM item_events e JOIN item_links l ON l.item_uid = e.item_uid
          WHERE l.kind = 'file' AND e.mail = 'owed'
            AND e.id IN (SELECT value FROM json_each(?)) LIMIT 1`
      )
      .get(eventIdsJson) !== undefined
  )
}

function fileLinkCacheVersion(db: SyncDatabase, localFileLinkVersion: number): string {
  // PRAGMA data_version catches external-connection writes; localFileLinkVersion catches only file-link-affecting writes here.
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  return `${dataVersion}:${localFileLinkVersion}`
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
  // Sparse branch (<64 total file links): avoids scanning open items when almost no items link files.
  const probe = db
    .prepare(`SELECT item_uid, ref FROM item_links WHERE kind = 'file' LIMIT ?`)
    .all(SPARSE_FILE_LINK_THRESHOLD)
  if (probe.length === 0) {
    return []
  }
  if (probe.length < SPARSE_FILE_LINK_THRESHOLD) {
    const uids = [...new Set(probe.map((row) => text(row, 'item_uid')))]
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
    return probe.filter((row) => activeSet.has(text(row, 'item_uid')))
  }
  // Dense branch: drive strictly from open/owed items via partial indexes + PK (item_uid, kind) so closed history is never scanned.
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

function resolveFileLinkCache(
  db: SyncDatabase,
  cacheRef: { current: BotItemFileLinkCache | null },
  localFileLinkVersion: number
): BotItemFileLinkCache {
  const version = fileLinkCacheVersion(db, localFileLinkVersion)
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

function hydrateRows(rows: readonly SqliteRow[]): BotItemCleanupRef[] {
  const byUid = new Map<
    string,
    BotItemCleanupRef & { links: { kind: BotItemLinkKind; ref: string }[] }
  >()
  for (const row of rows) {
    const uid = text(row, 'uid')
    let entry = byUid.get(uid)
    if (!entry) {
      entry = {
        uid,
        status: statusOf(row.status),
        hasOwedMail: integer(row, 'has_owed_mail') === 1,
        links: []
      }
      byUid.set(uid, entry)
    }
    if (typeof row.link_kind === 'string' && typeof row.link_ref === 'string') {
      const parsed = linkRecordOf({
        item_uid: uid,
        kind: row.link_kind,
        ref: row.link_ref,
        added_event: 0
      })
      if (parsed) {
        entry.links.push({ kind: parsed.kind, ref: parsed.ref })
      }
    }
  }
  return [...byUid.values()]
}

function collectTargetedCandidateUids(
  db: SyncDatabase,
  filter: BotItemCleanupRefFilter,
  fileCacheRef: { current: BotItemFileLinkCache | null },
  localFileLinkVersion: number
): Set<string> {
  const uids = new Set<string>(filter.itemUids ?? [])
  const addLinkRows = (sql: string, ...params: (string | number)[]): void => {
    for (const row of db.prepare(sql).all(...params)) {
      if (typeof row.item_uid === 'string') {
        uids.add(row.item_uid)
      }
    }
  }
  if (filter.dispatchRefs?.length) {
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'dispatch' AND ref IN (SELECT value FROM json_each(?))`,
      JSON.stringify(filter.dispatchRefs)
    )
  }
  if (filter.automationRefs?.length) {
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'automation' AND ref IN (SELECT value FROM json_each(?))`,
      JSON.stringify(filter.automationRefs)
    )
  }
  if (filter.prNumbers?.length) {
    // Uses idx_item_links_pr_number so leading zeros (#007), mixed case, and /pull/007/files all match in one indexed lookup.
    addLinkRows(
      `SELECT item_uid FROM item_links
        WHERE kind IN ('pr', 'url')
          AND (
            CASE
              WHEN instr(lower(ref), '/pull/') > 0 THEN CAST(substr(ref, instr(lower(ref), '/pull/') + 6) AS INTEGER)
              WHEN instr(ref, '#') > 0 THEN CAST(substr(ref, instr(ref, '#') + 1) AS INTEGER)
              ELSE CAST(ref AS INTEGER)
            END
          ) IN (SELECT value FROM json_each(?))`,
      JSON.stringify(filter.prNumbers)
    )
  }
  if (filter.urlRefs?.length) {
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'url' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      JSON.stringify(filter.urlRefs)
    )
  }
  if (filter.worktreePaths?.length) {
    const cache = resolveFileLinkCache(db, fileCacheRef, localFileLinkVersion)
    for (const path of filter.worktreePaths) {
      const { canonicalKey, wslLinuxKey, drvfsKey } = botWorktreePathLookupKeys(path)
      if (canonicalKey) {
        for (const uid of cache.byCanonicalAncestor.get(canonicalKey) ?? []) {
          uids.add(uid)
        }
      }
      if (drvfsKey) {
        for (const uid of cache.byCanonicalAncestor.get(drvfsKey) ?? []) {
          uids.add(uid)
        }
      }
      if (wslLinuxKey) {
        for (const uid of cache.byPosixAncestor.get(wslLinuxKey) ?? []) {
          uids.add(uid)
        }
      }
    }
  }
  return uids
}

/** Open items (and closed items with undelivered owed mail) with their links; targeted filters use indexed lookups only. */
export function queryOpenItemCleanupRefs(
  db: SyncDatabase,
  filter: BotItemCleanupRefFilter | undefined,
  fileCacheRef: { current: BotItemFileLinkCache | null },
  localFileLinkVersion = 0
): BotItemCleanupRef[] {
  if (!filter) {
    const rows = db
      .prepare(
        `WITH open_or_owed AS (
           SELECT uid, status, 0 AS has_owed_mail FROM items WHERE status NOT IN ('done', 'canceled')
           UNION ALL
           SELECT i.uid, i.status, 1 AS has_owed_mail
             FROM item_events e
             JOIN items i ON i.uid = e.item_uid
            WHERE e.mail = 'owed'
         ),
         grouped AS (SELECT uid, status, MAX(has_owed_mail) AS has_owed_mail FROM open_or_owed GROUP BY uid, status)
         SELECT g.uid, g.status, g.has_owed_mail, l.kind AS link_kind, l.ref AS link_ref
           FROM grouped g LEFT JOIN item_links l ON l.item_uid = g.uid`
      )
      .all()
    return hydrateRows(rows)
  }
  const candidateUids = collectTargetedCandidateUids(db, filter, fileCacheRef, localFileLinkVersion)
  if (candidateUids.size === 0) {
    return []
  }
  const rows = db
    .prepare(
      `WITH targeted AS (
         SELECT i.uid,
                i.status,
                CASE WHEN EXISTS (
                  SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed'
                ) THEN 1 ELSE 0 END AS has_owed_mail
           FROM items i
          WHERE i.uid IN (SELECT value FROM json_each(?))
            AND (
              i.status NOT IN ('done', 'canceled')
              OR EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed')
            )
       )
       SELECT t.uid, t.status, t.has_owed_mail, l.kind AS link_kind, l.ref AS link_ref
         FROM targeted t LEFT JOIN item_links l ON l.item_uid = t.uid`
    )
    .all(JSON.stringify([...candidateUids]))
  return hydrateRows(rows)
}
