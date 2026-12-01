import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type CoalescedSessionTabsFrame = RuntimeMobileSessionTabsResult & { removed?: true }

export const RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS = 16

export type SessionTabsStreamBatchCoalescer<TFrame extends CoalescedSessionTabsFrame> = {
  push: (frame: TFrame) => void
  flush: () => void
  cancel: () => void
}

function mergeCoalescedFrame<TFrame extends CoalescedSessionTabsFrame>(
  previous: TFrame,
  next: TFrame
): TFrame {
  if (next.snapshotVersion < previous.snapshotVersion) {
    return previous.agentSenderAssociations !== undefined ||
      next.agentSenderAssociations === undefined
      ? previous
      : { ...previous, agentSenderAssociations: next.agentSenderAssociations }
  }
  if (
    next.agentSenderAssociations !== undefined ||
    previous.agentSenderAssociations === undefined
  ) {
    return next
  }
  // Preserve sender-delta scopes carried by an earlier frame in the same coalesced batch.
  return { ...next, agentSenderAssociations: previous.agentSenderAssociations }
}

/** Leading+trailing per-frame batch coalescer for incoming session-tabs stream updates. */
export function createSessionTabsStreamBatchCoalescer<
  TFrame extends CoalescedSessionTabsFrame
>(options: {
  intervalMs?: number
  apply: (frames: readonly TFrame[]) => void
}): SessionTabsStreamBatchCoalescer<TFrame> {
  const intervalMs = options.intervalMs ?? RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS
  const queued: TFrame[] = []
  const lastIndexByWorktree = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const clearQueued = (): void => {
    queued.length = 0
    lastIndexByWorktree.clear()
  }

  const drain = (): boolean => {
    if (queued.length === 0) {
      return false
    }
    const batch = queued.slice()
    clearQueued()
    options.apply(batch)
    return true
  }

  const armCooldown = (): void => {
    if (timer !== null) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      if (drain()) {
        armCooldown()
      }
    }, intervalMs)
  }

  return {
    push(frame: TFrame): void {
      if (timer === null && queued.length === 0) {
        armCooldown()
        options.apply([frame])
        return
      }
      const existingIndex = lastIndexByWorktree.get(frame.worktree)
      const existing = existingIndex !== undefined ? queued[existingIndex] : undefined
      if (
        existing &&
        existingIndex !== undefined &&
        existing.publicationEpoch === frame.publicationEpoch &&
        (existing.removed === true) === (frame.removed === true)
      ) {
        queued[existingIndex] = mergeCoalescedFrame(existing, frame)
        return
      }
      const index = queued.push(frame) - 1
      lastIndexByWorktree.set(frame.worktree, index)
    },
    flush(): void {
      clearTimer()
      drain()
    },
    cancel(): void {
      clearTimer()
      clearQueued()
    }
  }
}
