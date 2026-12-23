import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type SessionTabsInventoryChange = RuntimeMobileSessionTabsResult & { removed?: true }

export const SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS = 50

type PendingEntry = {
  snapshot: SessionTabsInventoryChange
  changeSequence: number
  delivery?: 'reconciliation'
  contentRevision?: number
}

export type SessionTabsInventoryCoalescer = {
  enqueue: (
    snapshot: SessionTabsInventoryChange,
    changeSequence: number,
    delivery?: 'reconciliation',
    contentRevision?: number
  ) => void
  flushAll: () => void
  dispose: () => void
}

/** Leading+trailing per-stream coalescer keyed by worktree: immediate when idle, bounded under bursts. */
export function createSessionTabsInventoryCoalescer(options: {
  intervalMs?: number
  isClosed: () => boolean
  publish: (
    snapshot: SessionTabsInventoryChange,
    changeSequence: number,
    delivery?: 'reconciliation',
    contentRevision?: number
  ) => boolean
}): SessionTabsInventoryCoalescer {
  const intervalMs = options.intervalMs ?? SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS
  const pendingByWorktree = new Map<string, PendingEntry>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const armCooldown = (): void => {
    if (timer !== null || options.isClosed()) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      if (options.isClosed() || pendingByWorktree.size === 0) {
        pendingByWorktree.clear()
        return
      }
      const emitted = drainPending()
      if (emitted && !options.isClosed()) {
        armCooldown()
      }
    }, intervalMs)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  const drainPending = (): boolean => {
    if (pendingByWorktree.size === 0) {
      return false
    }
    const batch = Array.from(pendingByWorktree.values()).sort(
      (left, right) => left.changeSequence - right.changeSequence
    )
    pendingByWorktree.clear()
    let anyEmitted = false
    for (const item of batch) {
      if (options.isClosed()) {
        break
      }
      if (
        options.publish(item.snapshot, item.changeSequence, item.delivery, item.contentRevision)
      ) {
        anyEmitted = true
      }
    }
    return anyEmitted
  }

  return {
    enqueue(snapshot, changeSequence, delivery, contentRevision): void {
      if (options.isClosed()) {
        return
      }
      const existing = pendingByWorktree.get(snapshot.worktree)
      if (existing && changeSequence <= existing.changeSequence) {
        return
      }
      const urgent =
        delivery === 'reconciliation' ||
        snapshot.navigationIntent !== undefined ||
        snapshot.removed === true
      if (urgent) {
        if (existing) {
          pendingByWorktree.delete(snapshot.worktree)
          if (
            snapshot.removed !== true &&
            existing.snapshot.publicationEpoch !== snapshot.publicationEpoch
          ) {
            options.publish(
              existing.snapshot,
              existing.changeSequence,
              existing.delivery,
              existing.contentRevision
            )
            if (options.isClosed()) {
              return
            }
          }
        }
        options.publish(snapshot, changeSequence, delivery, contentRevision)
        return
      }
      if (existing && existing.snapshot.publicationEpoch !== snapshot.publicationEpoch) {
        pendingByWorktree.delete(snapshot.worktree)
        options.publish(
          existing.snapshot,
          existing.changeSequence,
          existing.delivery,
          existing.contentRevision
        )
        if (options.isClosed()) {
          return
        }
      }
      if (timer === null) {
        const emitted = options.publish(snapshot, changeSequence, delivery, contentRevision)
        if (emitted && !options.isClosed()) {
          armCooldown()
        }
        return
      }
      pendingByWorktree.set(snapshot.worktree, {
        snapshot,
        changeSequence,
        delivery,
        contentRevision
      })
    },
    flushAll(): void {
      clearTimer()
      drainPending()
    },
    dispose(): void {
      clearTimer()
      pendingByWorktree.clear()
    }
  }
}
