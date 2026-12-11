import { useCallback, useSyncExternalStore } from 'react'
import {
  applySleepingMailChange,
  type SleepingMailChange
} from '../../../shared/workspace/lifecycle/sleeping-mail-change'

const worktrees = new Set<string>()
const listenersByWorktree = new Map<string, Set<() => void>>()
const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe
const getFalse = (): boolean => false

/** A change notifies only the cards of the workspaces it names; a whole set notifies every card. */
export function applySleepingMailWorktrees(change: SleepingMailChange): void {
  const changed = applySleepingMailChange(worktrees, change)
  const notified = changed === 'all' ? listenersByWorktree.keys() : changed
  for (const worktreeId of notified) {
    for (const listener of listenersByWorktree.get(worktreeId) ?? []) {
      listener()
    }
  }
}

export function useHasSleepingMail(worktreeId: string, enabled = true): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const listeners = listenersByWorktree.get(worktreeId) ?? new Set()
      listenersByWorktree.set(worktreeId, listeners.add(listener))
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          listenersByWorktree.delete(worktreeId)
        }
      }
    },
    [worktreeId]
  )
  const getSnapshot = useCallback(() => worktrees.has(worktreeId), [worktreeId])
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? getSnapshot : getFalse,
    getFalse
  )
}
