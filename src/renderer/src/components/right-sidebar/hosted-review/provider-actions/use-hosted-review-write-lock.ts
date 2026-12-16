import { useCallback, useMemo, useRef, useState } from 'react'

export type HostedReviewWriteLock = {
  /** Whether any review write or its follow-up read is running. */
  writing: boolean
  isHeld: () => boolean
  /** Synchronous, so a second click can't start before React commits the first. */
  take: () => boolean
  release: () => void
}

/** One review write at a time, held until its post-write read settles. */
export function useHostedReviewWriteLock(): HostedReviewWriteLock {
  const held = useRef(false)
  const [writing, setWriting] = useState(false)
  const take = useCallback(() => {
    if (held.current) {
      return false
    }
    held.current = true
    setWriting(true)
    return true
  }, [])
  const release = useCallback(() => {
    held.current = false
    setWriting(false)
  }, [])
  const isHeld = useCallback(() => held.current, [])
  return useMemo(() => ({ writing, isHeld, take, release }), [writing, isHeld, take, release])
}
