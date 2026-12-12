import type { QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { restoreHomeQueries } from './home-query-restore'

// How long Feed's lists wait for the stored counts before drawing without them: short enough to stay under
// an opening stall; counts landing later ease Active open instead.
const STORED_COUNTS_WAIT_MS = 100

/** Restores the paired computers' stored Home rows; true once that settles, or after a short wait. */
export function useHomeStoredCountsRestore(
  queryClient: QueryClient,
  hostCatalog: readonly HostCatalogEntry[],
  hostCatalogLoaded: boolean
): boolean {
  // Starts once the first desktop list is up, so its keychain read doesn't compete with the list's. Call
  // it before Home's queries, whose observers then join this batched read instead of each reading its own
  // row. Feed's lists wait for it briefly so their first frame keeps Active's room.
  const storeRestoredRef = useRef(false)
  const [storedCountsSettled, setStoredCountsSettled] = useState(false)
  useEffect(() => {
    if (storeRestoredRef.current) {
      return
    }
    if (hostCatalog.length === 0) {
      // Nothing stored to wait for, and a computer paired later has no stored counts either.
      if (hostCatalogLoaded) {
        setStoredCountsSettled(true)
      }
      return
    }
    storeRestoredRef.current = true
    const restored = restoreHomeQueries(
      queryClient,
      hostCatalog.map((host) => host.id)
    )
    let cap: ReturnType<typeof setTimeout> | undefined
    const capped = new Promise<void>((resolve) => {
      cap = setTimeout(resolve, STORED_COUNTS_WAIT_MS)
    })
    void Promise.race([restored, capped]).finally(() => {
      clearTimeout(cap)
      setStoredCountsSettled(true)
    })
  }, [hostCatalog, hostCatalogLoaded, queryClient])
  return storedCountsSettled
}
