import { useCallback, useEffect, useRef, useState } from 'react'
import type { MobileSessionView } from '../storage/session-view-preferences'

type AcceptedPick = { view: MobileSessionView; hostViews: ReadonlyMap<string, MobileSessionView> }

/** How long a pick the host took may stand in for its answer when no new tab rows come. */
const ACCEPTED_PICK_HOLD_MS = 5_000

/** Picks this device sent to the host, shown until the host's snapshot answers for them. */
export function useHostPendingViews(
  hostId: string,
  worktreeId: string,
  hostViews: ReadonlyMap<string, MobileSessionView>
) {
  const [pendingViews, setPendingViews] = useState<ReadonlyMap<string, MobileSessionView>>(
    () => new Map()
  )
  const pendingViewsRef = useRef(pendingViews)
  pendingViewsRef.current = pendingViews
  const hostViewsRef = useRef(hostViews)
  hostViewsRef.current = hostViews
  const acceptedRef = useRef(new Map<string, AcceptedPick>())

  const release = useCallback((tabId: string) => {
    acceptedRef.current.delete(tabId)
    setPendingViews((pending) => {
      if (!pending.has(tabId)) {
        return pending
      }
      const next = new Map(pending)
      next.delete(tabId)
      return next
    })
  }, [])

  useEffect(() => {
    acceptedRef.current.clear()
    setPendingViews(new Map())
  }, [hostId, worktreeId])
  useEffect(() => {
    // After the host took a pick, its next snapshot decides, even when another client's later switch won.
    const settled = [...pendingViewsRef.current].filter(([tabId, view]) => {
      const accepted = acceptedRef.current.get(tabId)
      return (
        hostViews.get(tabId) === view ||
        (accepted?.view === view && accepted.hostViews !== hostViews)
      )
    })
    if (settled.length === 0) {
      return
    }
    for (const [tabId] of settled) {
      acceptedRef.current.delete(tabId)
    }
    setPendingViews((current) => {
      const next = new Map(current)
      for (const [tabId, view] of settled) {
        if (next.get(tabId) === view) {
          next.delete(tabId)
        }
      }
      return next.size === current.size ? current : next
    })
  }, [hostViews])

  /** Shows a pick at once; a pick the host already shows needs no hold, since nothing would clear it. */
  const hold = useCallback(
    (tabId: string, view: MobileSessionView) => {
      if (hostViewsRef.current.get(tabId) === view) {
        release(tabId)
        return
      }
      acceptedRef.current.delete(tabId)
      setPendingViews((pending) => new Map(pending).set(tabId, view))
    },
    [release]
  )

  /** Settles the tab's latest pick: a refused one stops overriding the host, an accepted one waits for its next
   *  snapshot, or a few seconds at most. */
  const settle = useCallback(
    (tabId: string, view: MobileSessionView, stored: boolean) => {
      if (!stored) {
        release(tabId)
      } else if (pendingViewsRef.current.get(tabId) === view) {
        const accepted = { view, hostViews: hostViewsRef.current }
        acceptedRef.current.set(tabId, accepted)
        // A host whose rows don't change (another client's later switch won) still gets the last word.
        setTimeout(() => {
          if (acceptedRef.current.get(tabId) === accepted) {
            release(tabId)
          }
        }, ACCEPTED_PICK_HOLD_MS)
      }
    },
    [release]
  )

  return { pendingViews, pendingViewsRef, hostViewsRef, hold, settle }
}
