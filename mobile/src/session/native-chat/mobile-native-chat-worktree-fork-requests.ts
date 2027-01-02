import type { MobileWorktreeForkMode } from '../mobile-structured-chat-worktree-fork'
import { useEffect, useSyncExternalStore } from 'react'

// The header's "…" menu sits outside the chat's fork provider; it asks the provider instead.
// Names the tab it was asked for, so a tab switch during the menu's close never forks another chat.
let pending: { mode: MobileWorktreeForkMode; tabId: string } | null = null
let version = 0
const listeners = new Set<() => void>()

/** Lets the open chat's fork provider hear a request. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Forks the open chat into a new worktree, from its newest response. */
export function requestMobileWorktreeFork(
  tabId: string,
  mode: MobileWorktreeForkMode = 'worktree'
): void {
  // With no chat showing, a kept request would fork whichever chat opens next.
  if (listeners.size === 0) {
    return
  }
  pending = { mode, tabId }
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

/** Hands the provider a pending request; `forkLatest` reports whether a response could fork. */
export function useMobileWorktreeForkRequest(
  activeTabId: string | undefined,
  forkLatest: (mode: MobileWorktreeForkMode) => boolean,
  onNothing: () => void
): void {
  const current = useSyncExternalStore(subscribe, () => version)
  useEffect(() => {
    const request = pending
    if (!request) {
      return
    }
    pending = null
    if (request.tabId !== activeTabId) {
      return
    }
    if (!forkLatest(request.mode)) {
      onNothing()
    }
  }, [activeTabId, current, forkLatest, onNothing])
}
