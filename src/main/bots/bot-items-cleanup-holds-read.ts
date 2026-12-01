// Strictly indexed cleanup-hold reads from active_item_links (open items and items with owed mail).
import type SyncDatabase from '../sqlite/sync-database'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from './bot-item-file-path-containment'

export type BotItemsCleanupHoldsQuery = {
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  /** Candidate worktree paths checked against an invalidated in-worker active file-link containment index. */
  worktreePaths?: readonly string[]
  /** Legacy flag for callers requesting the raw active file-link list directly. */
  includeFiles?: boolean
}

export type BotItemsCleanupHoldsResult = {
  dispatches: string[]
  prs: string[]
  automations: string[]
  /** Subset of queried `worktreePaths` that contain at least one active bot-item file link. */
  heldWorktreePaths: string[]
  files: string[]
  verified: boolean
}

type CachedFileHoldIndex = {
  dataVersion: number
  totalChanges: number
  ancestorKeys: ReadonlySet<string>
}

const fileHoldIndexByDb = new WeakMap<SyncDatabase, CachedFileHoldIndex>()

function readFileHoldIndex(db: SyncDatabase): ReadonlySet<string> {
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  const totalChangesRow = db.prepare('SELECT total_changes() AS n').get()
  const totalChanges = Number(totalChangesRow?.n ?? 0)
  const cached = fileHoldIndexByDb.get(db)
  if (cached && cached.dataVersion === dataVersion && cached.totalChanges === totalChanges) {
    return cached.ancestorKeys
  }
  const filePaths = db
    .prepare(`SELECT DISTINCT ref FROM active_item_links WHERE kind = 'file'`)
    .all()
    .map((row) => String(row.ref))
  const ancestorKeys = buildHeldFileAncestorKeySet(filePaths)
  fileHoldIndexByDb.set(db, { dataVersion, totalChanges, ancestorKeys })
  return ancestorKeys
}

export function readActiveBotItemCleanupHolds(
  db: SyncDatabase,
  query: BotItemsCleanupHoldsQuery
): BotItemsCleanupHoldsResult {
  const hasTable = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'active_item_links'")
      .get()
  )
  if (!hasTable) {
    return {
      dispatches: [],
      prs: [],
      automations: [],
      heldWorktreePaths: [],
      files: [],
      verified: false
    }
  }
  const dispatches =
    query.dispatches.length > 0
      ? db
          .prepare(
            `SELECT DISTINCT l.ref
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'dispatch' AND l.ref = target.value`
          )
          .all(JSON.stringify(query.dispatches))
          .map((row) => String(row.ref))
      : []
  const prs = new Set<string>()
  if (query.prs.length > 0) {
    const prJson = JSON.stringify(query.prs)
    for (const row of db
      .prepare(
        `SELECT DISTINCT l.ref
           FROM json_each(?) AS target
           CROSS JOIN active_item_links AS l INDEXED BY idx_active_item_links_pr_nocase
             ON l.kind = 'pr' AND l.ref = target.value COLLATE NOCASE`
      )
      .all(prJson)) {
      prs.add(String(row.ref))
    }
    // Non-github.com PR/MR links are stored under kind='url'; check exact PK matches too.
    for (const row of db
      .prepare(
        `SELECT DISTINCT l.ref
           FROM json_each(?) AS target
           CROSS JOIN active_item_links AS l
             ON l.kind = 'url' AND l.ref = target.value`
      )
      .all(prJson)) {
      prs.add(String(row.ref))
    }
  }
  const automations =
    query.automations.length > 0
      ? db
          .prepare(
            `SELECT DISTINCT l.ref
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'automation' AND l.ref = target.value`
          )
          .all(JSON.stringify(query.automations))
          .map((row) => String(row.ref))
      : []
  const heldWorktreePaths: string[] = []
  if (query.worktreePaths && query.worktreePaths.length > 0) {
    const ancestorKeys = readFileHoldIndex(db)
    if (ancestorKeys.size > 0) {
      for (const worktreePath of query.worktreePaths) {
        const normalized = normalizePathForContainment(worktreePath)
        if (normalized && ancestorKeys.has(normalized)) {
          heldWorktreePaths.push(worktreePath)
        }
      }
    }
  }
  const files = query.includeFiles
    ? db
        .prepare(`SELECT DISTINCT ref FROM active_item_links WHERE kind = 'file'`)
        .all()
        .map((row) => String(row.ref))
    : []
  return { dispatches, prs: [...prs], automations, heldWorktreePaths, files, verified: true }
}
