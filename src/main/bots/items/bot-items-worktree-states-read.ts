// Indexed, generation-cached read of linked open/done bot items for host-scoped worktree state projection.
import {
  normalizeRegisteredWorktreePath,
  parseBotItemFileLinkRef,
  resolveWorktreeExecutionHost
} from '#shared/bots/items/bot-item-open-worktrees'
import type SyncDatabase from '../../sqlite/sync-database'

export type WorktreeBotItemQueryEntry = {
  /** Host-qualified row key (e.g. `runtimeWorktreePsRowKey(row)`); defaults to `id`. */
  key?: string
  id: string
  hostId?: string | null
  path: string
  /** Current checkout creation epoch (ms); pre-creation `done` items are not inherited. */
  createdAt?: number
  dispatchIds?: readonly string[]
}

export type WorktreeBotItemState = {
  hasOpenItem: boolean
  hasDoneItem: boolean
}

type IndexedFileLinkItem = {
  status: 'open' | 'done'
  closedOrUpdatedAt: number
}

type CachedFileLinkIndex = {
  dataVersion: number
  totalChanges: number
  byHostAndPath: ReadonlyMap<string, readonly IndexedFileLinkItem[]>
}

const fileLinkIndexByDb = new WeakMap<SyncDatabase, CachedFileLinkIndex>()

function readFileLinkIndex(db: SyncDatabase): ReadonlyMap<string, readonly IndexedFileLinkItem[]> {
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  const totalChangesRow = db.prepare('SELECT total_changes() AS n').get()
  const totalChanges = Number(totalChangesRow?.n ?? 0)
  const cached = fileLinkIndexByDb.get(db)
  if (cached && cached.dataVersion === dataVersion && cached.totalChanges === totalChanges) {
    return cached.byHostAndPath
  }
  const byHostAndPath = new Map<string, IndexedFileLinkItem[]>()
  const rows = db
    .prepare(
      `SELECT l.ref, i.status, i.closed_at, i.updated_at
         FROM item_links AS l
         INNER JOIN items AS i ON i.uid = l.item_uid
         WHERE l.kind = 'file' AND i.status != 'canceled'`
    )
    .all()
  for (const row of rows) {
    const parsed = parseBotItemFileLinkRef(String(row.ref))
    if (!parsed) {
      continue
    }
    const status = String(row.status) === 'done' ? 'done' : 'open'
    const closedAt = typeof row.closed_at === 'number' ? row.closed_at : null
    const updatedAt = typeof row.updated_at === 'number' ? row.updated_at : 0
    const entry: IndexedFileLinkItem = { status, closedOrUpdatedAt: closedAt ?? updatedAt }
    const hostKey = `${parsed.hostId}\0${parsed.pathKey}`
    const bucket = byHostAndPath.get(hostKey)
    if (bucket) {
      bucket.push(entry)
    } else {
      byHostAndPath.set(hostKey, [entry])
    }
  }
  fileLinkIndexByDb.set(db, { dataVersion, totalChanges, byHostAndPath })
  return byHostAndPath
}

type IndexedTarget = {
  key: string
  createdAt?: number
}

function recordStatus(
  out: Record<string, WorktreeBotItemState>,
  targets: readonly IndexedTarget[],
  status: 'open' | 'done',
  closedOrUpdatedAt: number
): void {
  for (const target of targets) {
    if (
      status === 'done' &&
      target.createdAt !== undefined &&
      closedOrUpdatedAt < target.createdAt
    ) {
      continue
    }
    const entry = (out[target.key] ??= { hasOpenItem: false, hasDoneItem: false })
    if (status === 'open') {
      entry.hasOpenItem = true
    } else {
      entry.hasDoneItem = true
    }
  }
}

/**
 * Returns linked open/done bot item presence per queried worktree key, matching both `file:` links
 * (by host-scoped normalized cross-platform path) and `dispatch:` links (for dispatches that ran in
 * the worktree), respecting checkout `createdAt` boundaries so recreated checkouts never inherit
 * pre-creation `done` items.
 */
export function readWorktreeBotItemStates(
  db: SyncDatabase,
  worktrees: readonly WorktreeBotItemQueryEntry[]
): Record<string, WorktreeBotItemState> {
  if (worktrees.length === 0) {
    return {}
  }
  const byHostAndPath = new Map<string, IndexedTarget[]>()
  const byDispatchId = new Map<string, IndexedTarget[]>()
  for (const wt of worktrees) {
    const target: IndexedTarget = { key: wt.key ?? wt.id, createdAt: wt.createdAt }
    const pathKey = normalizeRegisteredWorktreePath(wt.path)
    if (pathKey) {
      const hostKey = `${resolveWorktreeExecutionHost(wt.hostId)}\0${pathKey}`
      const bucket = byHostAndPath.get(hostKey)
      if (bucket) {
        bucket.push(target)
      } else {
        byHostAndPath.set(hostKey, [target])
      }
    }
    for (const dispatchId of wt.dispatchIds ?? []) {
      const bucket = byDispatchId.get(dispatchId)
      if (bucket) {
        bucket.push(target)
      } else {
        byDispatchId.set(dispatchId, [target])
      }
    }
  }

  const out: Record<string, WorktreeBotItemState> = {}
  if (byHostAndPath.size > 0) {
    const index = readFileLinkIndex(db)
    for (const [hostKey, targets] of byHostAndPath) {
      const items = index.get(hostKey)
      if (!items) {
        continue
      }
      for (const item of items) {
        recordStatus(out, targets, item.status, item.closedOrUpdatedAt)
      }
    }
  }

  if (byDispatchId.size > 0) {
    const rows = db
      .prepare(
        `SELECT l.ref, i.status, i.closed_at, i.updated_at
           FROM json_each(?) AS target
           INNER JOIN item_links AS l ON l.kind = 'dispatch' AND l.ref = target.value
           INNER JOIN items AS i ON i.uid = l.item_uid
           WHERE i.status != 'canceled'`
      )
      .all(JSON.stringify([...byDispatchId.keys()]))
    for (const row of rows) {
      const targets = byDispatchId.get(String(row.ref))
      if (!targets) {
        continue
      }
      const status = String(row.status) === 'done' ? 'done' : 'open'
      const closedAt = typeof row.closed_at === 'number' ? row.closed_at : null
      const updatedAt = typeof row.updated_at === 'number' ? row.updated_at : 0
      recordStatus(out, targets, status, closedAt ?? updatedAt)
    }
  }

  return out
}
