// Indexed read of linked open/done bot items for worktree completion projection (`worktree.ps`).
import { normalizeBotItemFileRefPath } from '#shared/bots/items/bot-item-open-worktrees'
import type SyncDatabase from '../../sqlite/sync-database'

export type WorktreeBotItemQueryEntry = {
  id: string
  path: string
  dispatchIds?: readonly string[]
}

export type WorktreeBotItemState = {
  hasOpenItem: boolean
  hasDoneItem: boolean
}

function recordStatus(
  out: Record<string, WorktreeBotItemState>,
  worktreeIds: readonly string[],
  status: string
): void {
  const isDone = status === 'done'
  const isOpen = status !== 'done' && status !== 'canceled'
  if (!isDone && !isOpen) {
    return
  }
  for (const id of worktreeIds) {
    const entry = (out[id] ??= { hasOpenItem: false, hasDoneItem: false })
    if (isOpen) {
      entry.hasOpenItem = true
    } else if (isDone) {
      entry.hasDoneItem = true
    }
  }
}

/**
 * Returns linked open/done bot item presence per queried worktree ID, matching both `file:` links
 * (by normalized cross-platform path) and `dispatch:` links (for dispatches that ran in the worktree).
 */
export function readWorktreeBotItemStates(
  db: SyncDatabase,
  worktrees: readonly WorktreeBotItemQueryEntry[]
): Record<string, WorktreeBotItemState> {
  if (worktrees.length === 0) {
    return {}
  }
  const byNormalizedPath = new Map<string, string[]>()
  const byDispatchId = new Map<string, string[]>()
  for (const wt of worktrees) {
    const normalized = normalizeBotItemFileRefPath(wt.path)
    if (normalized) {
      const ids = byNormalizedPath.get(normalized)
      if (ids) {
        ids.push(wt.id)
      } else {
        byNormalizedPath.set(normalized, [wt.id])
      }
    }
    for (const dispatchId of wt.dispatchIds ?? []) {
      const ids = byDispatchId.get(dispatchId)
      if (ids) {
        ids.push(wt.id)
      } else {
        byDispatchId.set(dispatchId, [wt.id])
      }
    }
  }

  const out: Record<string, WorktreeBotItemState> = {}
  if (byNormalizedPath.size > 0) {
    const rows = db
      .prepare(
        `SELECT l.ref, i.status
           FROM item_links AS l
           INNER JOIN items AS i ON i.uid = l.item_uid
           WHERE l.kind = 'file' AND i.status != 'canceled'`
      )
      .all()
    for (const row of rows) {
      const key = normalizeBotItemFileRefPath(String(row.ref))
      const ids = key ? byNormalizedPath.get(key) : undefined
      if (ids) {
        recordStatus(out, ids, String(row.status))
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
      const ids = byDispatchId.get(String(row.ref))
      if (ids) {
        recordStatus(out, ids, String(row.status))
      }
    }
  }

  return out
}
