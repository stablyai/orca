import { useCallback, useMemo, useSyncExternalStore } from 'react'

export type HostedReviewWriteLock = {
  /** Whether any review write or its follow-up read is running for the current review key. */
  writing: boolean
  isHeld: () => boolean
  /** Synchronous, so a second click can't start before React commits the first. */
  take: () => boolean
  release: () => void
}

export type HostedReviewWriteLockStore = {
  isHeld: (reviewKey: string) => boolean
  take: (reviewKey: string) => boolean
  release: (reviewKey: string) => boolean
  onKeyChange: (reviewKey: string, listener: () => void) => () => void
  clear: () => void
}

export function createHostedReviewWriteLockStore(): HostedReviewWriteLockStore {
  const held = new Set<string>()
  const listenersByKey = new Map<string, Set<() => void>>()
  const notify = (key: string): void => {
    listenersByKey.get(key)?.forEach((listener) => listener())
  }
  return {
    isHeld: (key) => held.has(key),
    take: (key) => (held.has(key) ? false : (held.add(key), notify(key), true)),
    release: (key) => (held.delete(key) ? (notify(key), true) : false),
    onKeyChange: (key, listener) => {
      const listeners = listenersByKey.get(key) ?? new Set<() => void>()
      listeners.add(listener)
      listenersByKey.set(key, listeners)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          listenersByKey.delete(key)
        }
      }
    },
    clear: () => {
      const keys = [...held]
      held.clear()
      keys.forEach(notify)
    }
  }
}

const sharedWriteLockStore = createHostedReviewWriteLockStore()

export function resetHostedReviewWriteLockStore(): void {
  sharedWriteLockStore.clear()
}

if (import.meta !== undefined && import.meta.hot) {
  import.meta.hot.dispose(resetHostedReviewWriteLockStore)
}

/** One review write at a time per review key across all mounted views, held until its post-write read settles. */
export function useHostedReviewWriteLock(reviewKey: string): HostedReviewWriteLock {
  const listen = useCallback(
    (onStoreChange: () => void) => sharedWriteLockStore.onKeyChange(reviewKey, onStoreChange),
    [reviewKey]
  )
  const isHeld = useCallback(() => sharedWriteLockStore.isHeld(reviewKey), [reviewKey])
  const writing = useSyncExternalStore(listen, isHeld, isHeld)
  const take = useCallback(() => sharedWriteLockStore.take(reviewKey), [reviewKey])
  const release = useCallback(() => {
    sharedWriteLockStore.release(reviewKey)
  }, [reviewKey])
  return useMemo(() => ({ writing, isHeld, take, release }), [writing, isHeld, take, release])
}
