import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { BotItemLinkKind, BotItemStatus } from '../../shared/bots/bot-items'
import { botWorktreePathLookupKeys } from '../workspaces/cleanup/workspace-cleanup-bot-path-containment'
import { integer, linkRecordOf, statusOf, text } from './bot-items-rows'
import { BOT_ITEM_LINK_PR_NUMBER_SQL } from './bot-items-schema'
import { resolveBotItemFileLinkCache, type BotItemFileLinkCache } from './bot-items-file-link-cache'

export {
  closedFileItemGainedFirstOwedMail,
  closedFileItemLostLastOwedMail,
  statusFlipAffectsFileCache,
  type BotItemFileLinkCache
} from './bot-items-file-link-cache'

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

const SPARSE_LINK_PROBE_LIMIT = 256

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

function collectActiveUidsForLinkBranch(
  db: SyncDatabase,
  uids: Set<string>,
  probeSql: string,
  denseOpenSql: string,
  denseLinkSql: string,
  paramJson: string
): void {
  const probe = db.prepare(`${probeSql} LIMIT ?`).all(paramJson, SPARSE_LINK_PROBE_LIMIT)
  if (probe.length === 0) {
    return
  }
  if (probe.length < SPARSE_LINK_PROBE_LIMIT) {
    const candidateUids = [...new Set(probe.map((row) => text(row, 'item_uid')))]
    const active = db
      .prepare(
        `SELECT i.uid FROM items i
          WHERE i.uid IN (SELECT value FROM json_each(?))
            AND (
              i.status NOT IN ('done', 'canceled')
              OR EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = i.uid AND e.mail = 'owed')
            )`
      )
      .all(JSON.stringify(candidateUids))
    for (const row of active) {
      uids.add(text(row, 'uid'))
    }
    return
  }
  // When >=256 historical links match, prefer open_or_owed if active items are sparse (<256), else filter links in SQL so closed UIDs never cross to JS.
  const openProbe = db
    .prepare(`SELECT uid FROM items WHERE status NOT IN ('done', 'canceled') LIMIT ?`)
    .all(SPARSE_LINK_PROBE_LIMIT)
  const sql = openProbe.length < SPARSE_LINK_PROBE_LIMIT ? denseOpenSql : denseLinkSql
  for (const row of db.prepare(sql).all(paramJson)) {
    uids.add(text(row, 'item_uid'))
  }
}

function hasIndex(db: SyncDatabase, name: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) !==
    undefined
  )
}

function collectTargetedCandidateUids(
  db: SyncDatabase,
  filter: BotItemCleanupRefFilter,
  fileCacheRef: { current: BotItemFileLinkCache | null },
  localFileLinkVersion: number
): Set<string> {
  const uids = new Set<string>(filter.itemUids ?? [])
  const openOrOwedCte = `WITH open_or_owed AS (
    SELECT uid FROM items WHERE status NOT IN ('done', 'canceled')
    UNION
    SELECT item_uid AS uid FROM item_events WHERE mail = 'owed'
  )`
  const activeLinkPredicate = `(
    EXISTS (SELECT 1 FROM items i WHERE i.uid = item_links.item_uid AND i.status NOT IN ('done', 'canceled'))
    OR EXISTS (SELECT 1 FROM item_events e WHERE e.item_uid = item_links.item_uid AND e.mail = 'owed')
  )`
  if (filter.dispatchRefs?.length) {
    collectActiveUidsForLinkBranch(
      db,
      uids,
      `SELECT item_uid FROM item_links WHERE kind = 'dispatch' AND ref IN (SELECT value FROM json_each(?))`,
      `${openOrOwedCte} SELECT l.item_uid FROM open_or_owed o CROSS JOIN item_links l
        WHERE l.item_uid = o.uid AND l.kind = 'dispatch' AND l.ref IN (SELECT value FROM json_each(?))`,
      `SELECT item_uid FROM item_links WHERE kind = 'dispatch' AND ref IN (SELECT value FROM json_each(?)) AND ${activeLinkPredicate}`,
      JSON.stringify(filter.dispatchRefs)
    )
  }
  if (filter.automationRefs?.length) {
    collectActiveUidsForLinkBranch(
      db,
      uids,
      `SELECT item_uid FROM item_links WHERE kind = 'automation' AND ref IN (SELECT value FROM json_each(?))`,
      `${openOrOwedCte} SELECT l.item_uid FROM open_or_owed o CROSS JOIN item_links l
        WHERE l.item_uid = o.uid AND l.kind = 'automation' AND l.ref IN (SELECT value FROM json_each(?))`,
      `SELECT item_uid FROM item_links WHERE kind = 'automation' AND ref IN (SELECT value FROM json_each(?)) AND ${activeLinkPredicate}`,
      JSON.stringify(filter.automationRefs)
    )
  }
  if (filter.prNumbers?.length) {
    const indexedBy = hasIndex(db, 'idx_item_links_pr_num_v2')
      ? 'INDEXED BY idx_item_links_pr_num_v2'
      : ''
    collectActiveUidsForLinkBranch(
      db,
      uids,
      `SELECT item_uid FROM item_links ${indexedBy}
        WHERE kind IN ('pr', 'url') AND (${BOT_ITEM_LINK_PR_NUMBER_SQL}) IN (SELECT value FROM json_each(?))`,
      `${openOrOwedCte} SELECT l.item_uid FROM open_or_owed o CROSS JOIN item_links l
        WHERE l.item_uid = o.uid AND l.kind IN ('pr', 'url')
          AND (${BOT_ITEM_LINK_PR_NUMBER_SQL}) IN (SELECT value FROM json_each(?))`,
      `SELECT item_uid FROM item_links ${indexedBy}
        WHERE kind IN ('pr', 'url') AND (${BOT_ITEM_LINK_PR_NUMBER_SQL}) IN (SELECT value FROM json_each(?)) AND ${activeLinkPredicate}`,
      JSON.stringify(filter.prNumbers)
    )
  }
  if (filter.urlRefs?.length) {
    collectActiveUidsForLinkBranch(
      db,
      uids,
      `SELECT item_uid FROM item_links WHERE kind = 'url' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      `${openOrOwedCte} SELECT l.item_uid FROM open_or_owed o CROSS JOIN item_links l
        WHERE l.item_uid = o.uid AND l.kind = 'url' AND l.ref COLLATE NOCASE IN (SELECT value FROM json_each(?))`,
      `SELECT item_uid FROM item_links WHERE kind = 'url' AND ref COLLATE NOCASE IN (SELECT value FROM json_each(?)) AND ${activeLinkPredicate}`,
      JSON.stringify(filter.urlRefs)
    )
  }
  if (filter.worktreePaths?.length) {
    const cache = resolveBotItemFileLinkCache(db, fileCacheRef, localFileLinkVersion)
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
