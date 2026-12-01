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
  prRefs?: readonly string[]
  prUrlPrefixes?: readonly string[]
  urlRefs?: readonly string[]
  automationRefs?: readonly string[]
  worktreePaths?: readonly string[]
}

export type BotItemFileLinkCache = {
  version: string
  byCanonicalAncestor: Map<string, Set<string>>
  byPosixAncestor: Map<string, Set<string>>
}

const PR_URL_SUFFIX_RANGES: readonly [string, string][] = [
  ['/', '0'],
  ['?', '@'],
  ['#', '$']
]

function dbChangeVersion(db: SyncDatabase): string {
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  const row = db.prepare('SELECT total_changes() AS n').get()
  const totalChanges = Number(row?.n ?? 0)
  return `${dataVersion}:${totalChanges}`
}

function addUid(map: Map<string, Set<string>>, key: string, uid: string): void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(uid)
}

function resolveFileLinkCache(
  db: SyncDatabase,
  cacheRef: { current: BotItemFileLinkCache | null }
): BotItemFileLinkCache {
  const version = dbChangeVersion(db)
  if (cacheRef.current?.version === version) {
    return cacheRef.current
  }
  const byCanonicalAncestor = new Map<string, Set<string>>()
  const byPosixAncestor = new Map<string, Set<string>>()
  // O(1) B-tree seek via idx_item_links_ref: skip join entirely when no file links exist.
  const hasAnyFileLink = db.prepare(`SELECT 1 FROM item_links WHERE kind = 'file' LIMIT 1`).get()
  if (hasAnyFileLink) {
    const rows = db
      .prepare(
        `WITH open_or_owed AS (
           SELECT uid FROM items WHERE status NOT IN ('done', 'canceled')
           UNION
           SELECT item_uid AS uid FROM item_events WHERE mail = 'owed'
         )
         SELECT l.item_uid, l.ref
           FROM item_links l
           JOIN open_or_owed o ON o.uid = l.item_uid
          WHERE l.kind = 'file'`
      )
      .all()
    for (const row of rows) {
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
  fileCacheRef: { current: BotItemFileLinkCache | null }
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
  if (filter.prRefs?.length) {
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'pr' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      JSON.stringify(filter.prRefs)
    )
  }
  if (filter.urlRefs?.length) {
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'url' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      JSON.stringify(filter.urlRefs)
    )
  }
  if (filter.prUrlPrefixes?.length) {
    const exactUrls: string[] = []
    for (const prefix of filter.prUrlPrefixes) {
      exactUrls.push(prefix)
      for (const [lo, hi] of PR_URL_SUFFIX_RANGES) {
        addLinkRows(
          `SELECT item_uid FROM item_links WHERE kind = 'url' AND ref COLLATE NOCASE >= ? AND ref COLLATE NOCASE < ?`,
          `${prefix}${lo}`,
          `${prefix}${hi}`
        )
        addLinkRows(
          `SELECT item_uid FROM item_links WHERE kind = 'pr' AND ref COLLATE NOCASE >= ? AND ref COLLATE NOCASE < ?`,
          `${prefix}${lo}`,
          `${prefix}${hi}`
        )
      }
    }
    const exactJson = JSON.stringify(exactUrls)
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'url' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      exactJson
    )
    addLinkRows(
      `SELECT item_uid FROM item_links WHERE kind = 'pr' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      exactJson
    )
  }
  if (filter.worktreePaths?.length) {
    const cache = resolveFileLinkCache(db, fileCacheRef)
    for (const path of filter.worktreePaths) {
      const { canonicalKey, wslLinuxKey } = botWorktreePathLookupKeys(path)
      if (canonicalKey) {
        for (const uid of cache.byCanonicalAncestor.get(canonicalKey) ?? []) {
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
  fileCacheRef: { current: BotItemFileLinkCache | null }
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
  const candidateUids = collectTargetedCandidateUids(db, filter, fileCacheRef)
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
