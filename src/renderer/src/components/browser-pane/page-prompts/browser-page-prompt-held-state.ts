import { useCallback, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type KeyedPresenceCounter = {
  add: (key: string) => void
  remove: (key: string) => void
  clear: () => void
  has: (key: string) => boolean
  subscribe: (key: string, listener: () => void) => () => void
}

function createKeyedPresenceCounter(): KeyedPresenceCounter {
  const counts = new Map<string, number>()
  const listenersByKey = new Map<string, Set<() => void>>()

  const notify = (key: string): void => {
    for (const listener of listenersByKey.get(key) ?? []) {
      listener()
    }
  }

  const adjust = (key: string, delta: 1 | -1): void => {
    const prev = counts.get(key) ?? 0
    const next = Math.max(0, prev + delta)
    if (next === 0) {
      counts.delete(key)
    } else {
      counts.set(key, next)
    }
    if (prev > 0 !== next > 0) {
      notify(key)
    }
  }

  return {
    add: (key) => adjust(key, 1),
    remove: (key) => adjust(key, -1),
    clear: () => {
      const activeKeys = [...counts.keys()]
      counts.clear()
      for (const key of activeKeys) {
        notify(key)
      }
    },
    has: (key) => (counts.get(key) ?? 0) > 0,
    subscribe: (key, listener) => {
      const set = listenersByKey.get(key) ?? new Set<() => void>()
      set.add(listener)
      listenersByKey.set(key, set)
      return () => {
        set.delete(listener)
        if (set.size === 0 && listenersByKey.get(key) === set) {
          listenersByKey.delete(key)
        }
      }
    }
  }
}

const heldPages = createKeyedPresenceCounter()
const heldWorktrees = createKeyedPresenceCounter()
/** Pages with an unanswered prompt, held or on screen. */
const askingPages = createKeyedPresenceCounter()

export const recordAskingBrowserPage = (browserPageId: string): void =>
  askingPages.add(browserPageId)

export const releaseAskingBrowserPage = (browserPageId: string): void =>
  askingPages.remove(browserPageId)

export const isBrowserPageAsking = (browserPageId: string): boolean =>
  askingPages.has(browserPageId)

export function recordHeldBrowserPagePrompt(
  browserPageId: string,
  worktreeId: string | null
): void {
  heldPages.add(browserPageId)
  if (worktreeId) {
    heldWorktrees.add(worktreeId)
  }
}

export function releaseHeldBrowserPagePrompt(
  browserPageId: string,
  worktreeId: string | null
): void {
  heldPages.remove(browserPageId)
  if (worktreeId) {
    heldWorktrees.remove(worktreeId)
  }
}

export function moveHeldBrowserPagePromptWorktree(
  fromWorktreeId: string | null,
  toWorktreeId: string | null
): void {
  if (fromWorktreeId === toWorktreeId) {
    return
  }
  if (fromWorktreeId) {
    heldWorktrees.remove(fromWorktreeId)
  }
  if (toWorktreeId) {
    heldWorktrees.add(toWorktreeId)
  }
}

export function clearHeldBrowserPagePrompts(): void {
  heldPages.clear()
  heldWorktrees.clear()
  askingPages.clear()
}

export function hasHeldBrowserPagePrompt(browserPageId: string): boolean {
  return heldPages.has(browserPageId)
}

export function hasHeldWorktreeBrowserPrompt(worktreeId: string): boolean {
  return heldWorktrees.has(worktreeId)
}

export function useBrowserPagesHaveHeldPrompt(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  const key = browserPageIds.filter((id): id is string => id != null).join('\0')
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!key) {
        return () => {}
      }
      const unsubscribes = key.split('\0').map((id) => heldPages.subscribe(id, listener))
      return () => {
        for (const unsubscribe of unsubscribes) {
          unsubscribe()
        }
      }
    },
    [key]
  )
  const getSnapshot = useCallback(
    () => (key ? key.split('\0').some((id) => heldPages.has(id)) : false),
    [key]
  )
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

const getFalse = (): boolean => false

export function useWorktreeHasHeldBrowserPrompt(worktreeId: string, enabled = true): boolean {
  const subscribe = useCallback(
    (listener: () => void) => heldWorktrees.subscribe(worktreeId, listener),
    [worktreeId]
  )
  const getSnapshot = useCallback(() => heldWorktrees.has(worktreeId), [worktreeId])
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? getSnapshot : getFalse,
    getFalse
  )
}
