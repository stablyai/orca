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

export type WorktreeBotItemRegisteredCheckout = {
  hostId?: string | null
  path: string
}

export type WorktreeBotItemState = {
  hasOpenItem: boolean
  hasDoneItem: boolean
}

type IndexedFileLinkItem = {
  status: 'open' | 'done'
  linkedAt: number
  /** Exact undecoded host+path key, used to avoid applying legacy UNC fallback when a literal-% checkout exists. */
  rawKey: string
}

type CachedFileLinkIndex = {
  dataVersion: number
  totalChanges: number
  byHostAndPath: ReadonlyMap<string, readonly IndexedFileLinkItem[]>
  byLegacyDecodedHostAndPath: ReadonlyMap<string, readonly IndexedFileLinkItem[]>
}

const fileLinkIndexByDb = new WeakMap<SyncDatabase, CachedFileLinkIndex>()

function pushIndexEntry(
  map: Map<string, IndexedFileLinkItem[]>,
  key: string,
  entry: IndexedFileLinkItem
): void {
  const bucket = map.get(key)
  if (bucket) {
    bucket.push(entry)
  } else {
    map.set(key, [entry])
  }
}

function readFileLinkIndex(db: SyncDatabase): CachedFileLinkIndex {
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  const totalChangesRow = db.prepare('SELECT total_changes() AS n').get()
  const totalChanges = Number(totalChangesRow?.n ?? 0)
  const cached = fileLinkIndexByDb.get(db)
  if (cached && cached.dataVersion === dataVersion && cached.totalChanges === totalChanges) {
    return cached
  }
  const byHostAndPath = new Map<string, IndexedFileLinkItem[]>()
  const byLegacyDecodedHostAndPath = new Map<string, IndexedFileLinkItem[]>()
  const rows = db
    .prepare(
      `SELECT l.ref, i.status, COALESCE(e.created_at, i.created_at) AS linked_at
         FROM item_links AS l
         INNER JOIN items AS i ON i.uid = l.item_uid
         LEFT JOIN item_events AS e ON e.id = l.added_event
         WHERE l.kind = 'file' AND i.status != 'canceled'`
    )
    .all()
  for (const row of rows) {
    const parsed = parseBotItemFileLinkRef(String(row.ref))
    if (!parsed) {
      continue
    }
    const status = String(row.status) === 'done' ? 'done' : 'open'
    const linkedAt = typeof row.linked_at === 'number' ? row.linked_at : 0
    const rawKey = `${parsed.hostId}\0${parsed.pathKey}`
    const entry: IndexedFileLinkItem = { status, linkedAt, rawKey }
    pushIndexEntry(byHostAndPath, rawKey, entry)
    if (parsed.legacyDecodedPathKey) {
      pushIndexEntry(
        byLegacyDecodedHostAndPath,
        `${parsed.hostId}\0${parsed.legacyDecodedPathKey}`,
        entry
      )
    }
  }
  const next: CachedFileLinkIndex = {
    dataVersion,
    totalChanges,
    byHostAndPath,
    byLegacyDecodedHostAndPath
  }
  fileLinkIndexByDb.set(db, next)
  return next
}

type IndexedTarget = {
  key: string
  createdAt?: number
}

function recordStatus(
  out: Record<string, WorktreeBotItemState>,
  targets: readonly IndexedTarget[],
  status: 'open' | 'done',
  linkedAt: number | null
): void {
  for (const target of targets) {
    // A `file:` link attached before this checkout was created belonged to a prior checkout at the same path.
    if (linkedAt !== null && target.createdAt !== undefined && linkedAt < target.createdAt) {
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
 * the worktree), qualifying `file:` links by link attachment time (`added_event`) against `createdAt`
 * so prior checkouts' links neither complete nor veto a recreated checkout.
 */
export function readWorktreeBotItemStates(
  db: SyncDatabase,
  worktrees: readonly WorktreeBotItemQueryEntry[],
  allRegisteredWorktrees?: readonly WorktreeBotItemRegisteredCheckout[]
): Record<string, WorktreeBotItemState> {
  if (worktrees.length === 0) {
    return {}
  }
  const byHostAndPath = new Map<string, IndexedTarget[]>()
  const byDispatchId = new Map<string, IndexedTarget[]>()
  const registeredHostPathKeys = new Set<string>()
  for (const wt of worktrees) {
    const target: IndexedTarget = { key: wt.key ?? wt.id, createdAt: wt.createdAt }
    const wtHost = resolveWorktreeExecutionHost(wt.hostId)
    const pathKey = normalizeRegisteredWorktreePath(wt.path, wtHost)
    if (pathKey) {
      const hostKey = `${wtHost}\0${pathKey}`
      registeredHostPathKeys.add(hostKey)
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
  for (const wt of allRegisteredWorktrees ?? []) {
    const wtHost = resolveWorktreeExecutionHost(wt.hostId)
    const pathKey = normalizeRegisteredWorktreePath(wt.path, wtHost)
    if (pathKey) {
      registeredHostPathKeys.add(`${wtHost}\0${pathKey}`)
    }
  }

  const out: Record<string, WorktreeBotItemState> = {}
  if (byHostAndPath.size > 0) {
    const index = readFileLinkIndex(db)
    for (const [hostKey, targets] of byHostAndPath) {
      const exactItems = index.byHostAndPath.get(hostKey)
      if (exactItems) {
        for (const item of exactItems) {
          recordStatus(out, targets, item.status, item.linkedAt)
        }
      }
      const legacyItems = index.byLegacyDecodedHostAndPath.get(hostKey)
      if (legacyItems) {
        for (const item of legacyItems) {
          if (registeredHostPathKeys.has(item.rawKey)) {
            continue
          }
          recordStatus(out, targets, item.status, item.linkedAt)
        }
      }
    }
  }

  if (byDispatchId.size > 0) {
    const rows = db
      .prepare(
        `SELECT l.ref, i.status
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
      // Dispatch IDs were already fenced against checkout creation by `readWorktreeDispatchStates`.
      recordStatus(out, targets, status, null)
    }
  }

  return out
}
