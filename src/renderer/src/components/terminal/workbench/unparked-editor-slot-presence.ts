import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

// Tracks live (unparked or still disposing) editor slots per worktree so split-layout release waits for safe parking.
const unparkedCountByWorktree = new Map<string, number>()
const listenersByWorktree = new Map<string, Set<() => void>>()
let unparkedEditorSlotPresenceRevision = 0

export function getUnparkedEditorSlotPresenceRevision(): number {
  return unparkedEditorSlotPresenceRevision
}

function notify(worktreeId: string): void {
  listenersByWorktree.get(worktreeId)?.forEach((listener) => listener())
}

function subscribe(worktreeId: string, listener: () => void): () => void {
  const listeners = listenersByWorktree.get(worktreeId) ?? new Set()
  listeners.add(listener)
  listenersByWorktree.set(worktreeId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      listenersByWorktree.delete(worktreeId)
    }
  }
}

export function hasUnparkedEditorSlot(worktreeId: string): boolean {
  return unparkedCountByWorktree.has(worktreeId)
}

export function markEditorSlotUnparked(worktreeId: string): () => void {
  const becameActive = !unparkedCountByWorktree.has(worktreeId)
  unparkedCountByWorktree.set(worktreeId, (unparkedCountByWorktree.get(worktreeId) ?? 0) + 1)
  if (becameActive) {
    unparkedEditorSlotPresenceRevision += 1
    notify(worktreeId)
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const count = (unparkedCountByWorktree.get(worktreeId) ?? 1) - 1
    if (count > 0) {
      unparkedCountByWorktree.set(worktreeId, count)
    } else {
      unparkedCountByWorktree.delete(worktreeId)
      unparkedEditorSlotPresenceRevision += 1
      notify(worktreeId)
    }
  }
}

/** Subscribes only while enabled so active workspaces never rerender on slot transitions. */
export function useHasUnparkedEditorSlot(worktreeId: string, enabled: boolean): boolean {
  const subscribeWorktree = useCallback(
    (listener: () => void) => (enabled ? subscribe(worktreeId, listener) : subscribeToNothing()),
    [enabled, worktreeId]
  )
  return useSyncExternalStore(subscribeWorktree, () =>
    enabled ? hasUnparkedEditorSlot(worktreeId) : false
  )
}

export function useUnparkedEditorSlotPresence(worktreeId: string, active: boolean): void {
  useEffect(() => (active ? markEditorSlotUnparked(worktreeId) : undefined), [worktreeId, active])
}
