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
  // Claimed when a read starts, so Retry or an opened item's first read wakes once; re-reads stay passive.
  const claimWake = useCallback(
    (key: string): boolean => {
      const wake = wakeNext.current || (wakeOnOpen && openedKey.current !== key)
      openedKey.current = key
      wakeNext.current = false
      return wake
    },
    [wakeOnOpen]
  )
  const retryStartingWsl = useCallback((): void => {
    wakeNext.current = true
    invalidateCurrentDetailsCache()
  }, [invalidateCurrentDetailsCache])

  return { invalidateCurrentDetailsCache, claimWake, retryStartingWsl }
}
