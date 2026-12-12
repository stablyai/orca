import { useEffect, useState } from 'react'

const pendingFixChecksWorktrees = new Set<string>()
const fixChecksListeners = new Map<string, Set<() => void>>()

export function requestPullRequestTabFixChecks(worktreeId: string): void {
  const listeners = fixChecksListeners.get(worktreeId)
  if (listeners && listeners.size > 0) {
    for (const listener of listeners) {
      listener()
    }
    return
  }
  pendingFixChecksWorktrees.add(worktreeId)
}

export function consumePendingPullRequestTabFixChecks(worktreeId: string): boolean {
  return pendingFixChecksWorktrees.delete(worktreeId)
}

export function subscribePullRequestTabFixChecks(
  worktreeId: string,
  listener: () => void
): () => void {
  let listeners = fixChecksListeners.get(worktreeId)
  if (!listeners) {
    listeners = new Set()
    fixChecksListeners.set(worktreeId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      fixChecksListeners.delete(worktreeId)
    }
  }
}

export function usePullRequestTabFixChecksHandoff({
  worktreeId,
  reviewKey,
  isVisible,
  checksReady,
  checksFailed,
  disabledReason,
  onFixChecks
}: {
  worktreeId: string | null
  reviewKey: string
  isVisible: boolean
  checksReady: boolean
  checksFailed: boolean
  disabledReason: string | null | undefined
  onFixChecks: () => void | Promise<void>
}): void {
  const [requested, setRequested] = useState<{ reviewKey: string; active: boolean }>({
    reviewKey,
    active: false
  })
  const fixRequested = requested.reviewKey === reviewKey && requested.active

  useEffect(() => {
    if (!isVisible || !worktreeId) {
      // Leaving the tab cancels an in-flight Fix request so returning later does not fire unexpectedly.
      setRequested((prev) => (prev.active ? { reviewKey, active: false } : prev))
      return
    }
    if (consumePendingPullRequestTabFixChecks(worktreeId)) {
      setRequested({ reviewKey, active: true })
    }
    return subscribePullRequestTabFixChecks(worktreeId, () => {
      setRequested({ reviewKey, active: true })
    })
  }, [isVisible, reviewKey, worktreeId])

  useEffect(() => {
    if (!fixRequested || !isVisible) {
      return
    }
    if (checksFailed) {
      setRequested({ reviewKey, active: false })
      return
    }
    if (!checksReady) {
      return
    }
    setRequested({ reviewKey, active: false })
    if (!disabledReason) {
      void onFixChecks()
    }
  }, [checksFailed, checksReady, disabledReason, fixRequested, isVisible, onFixChecks, reviewKey])
}
