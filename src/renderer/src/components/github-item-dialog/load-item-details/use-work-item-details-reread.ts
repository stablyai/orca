import { useCallback, useRef } from 'react'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import {
  invalidateWorkItemDetailsCacheByMatch,
  invalidateWorkItemDetailsCacheForKey
} from './work-item-details-cache'

/** Owes a details re-read, and decides which reads may start a stopped WSL distro (E9). */
export function useWorkItemDetailsReread(args: {
  workItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  detailsCacheKey: string | null
  wakeOnOpen: boolean
}) {
  const { workItem, repoPath, effectiveRepoId, detailsCacheKey, wakeOnOpen } = args
  const invalidateCurrentDetailsCache = useCallback((): void => {
    if (!workItem) {
      return
    }
    // Invalidate all source variants for local repos; runtime-only entries require their exact scoped key.
    if (repoPath) {
      invalidateWorkItemDetailsCacheByMatch({
        repoPath,
        repoId: effectiveRepoId ?? undefined,
        type: workItem.type,
        number: workItem.number
      })
      return
    }
    if (detailsCacheKey) {
      invalidateWorkItemDetailsCacheForKey(detailsCacheKey)
    }
  }, [detailsCacheKey, effectiveRepoId, repoPath, workItem])

  const openedKey = useRef<string | null>(null)
  const wakeNext = useRef(false)
  // Claimed when the key is first seen: only the read this open starts may wake, never a later re-read.
  const claimOpenWake = useCallback(
    (key: string): boolean => {
      const opened = wakeOnOpen && openedKey.current !== key
      openedKey.current = key
      return opened
    },
    [wakeOnOpen]
  )
  // Claimed when a read starts, so a Retry joined to a read in flight wakes the next one.
  const claimRetryWake = useCallback((): boolean => {
    const wake = wakeNext.current
    wakeNext.current = false
    return wake
  }, [])
  const retryStartingWsl = useCallback((): void => {
    wakeNext.current = true
    invalidateCurrentDetailsCache()
  }, [invalidateCurrentDetailsCache])

  return { invalidateCurrentDetailsCache, claimOpenWake, claimRetryWake, retryStartingWsl }
}
