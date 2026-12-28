import { useCallback, useMemo, useRef, useState } from 'react'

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
  snapshot: () => ReadonlySet<string>
}

export function createHostedReviewWriteLockStore(): HostedReviewWriteLockStore {
  const held = new Set<string>()
  return {
    isHeld: (reviewKey) => held.has(reviewKey),
    take: (reviewKey) => {
      if (held.has(reviewKey)) {
        return false
      }
      held.add(reviewKey)
      return true
    },
    release: (reviewKey) => held.delete(reviewKey),
    snapshot: () => new Set(held)
  }
}

/** One review write at a time per review key, held until its post-write read settles. */
export function useHostedReviewWriteLock(reviewKey: string): HostedReviewWriteLock {
  const storeRef = useRef<HostedReviewWriteLockStore | null>(null)
  const [heldKeys, setHeldKeys] = useState<ReadonlySet<string>>(() => new Set())
  const take = useCallback(() => {
    let store = storeRef.current
    if (!store) {
      store = createHostedReviewWriteLockStore()
      storeRef.current = store
    }
    if (!store.take(reviewKey)) {
      return false
    }
    setHeldKeys(store.snapshot())
    return true
  }, [reviewKey])
  const release = useCallback(() => {
    const store = storeRef.current
    if (!store?.release(reviewKey)) {
      return
    }
    setHeldKeys(store.snapshot())
  }, [reviewKey])
  const isHeld = useCallback(() => storeRef.current?.isHeld(reviewKey) ?? false, [reviewKey])
  const writing = heldKeys.has(reviewKey)
  return useMemo(() => ({ writing, isHeld, take, release }), [writing, isHeld, take, release])
}
