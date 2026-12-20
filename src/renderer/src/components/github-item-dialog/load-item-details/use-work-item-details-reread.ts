import { useCallback, useRef } from 'react'
import { useAppStore } from '@/store'
import {
  isGitHubItemOpenActFor,
  type GitHubItemOpenAct
} from '@/lib/work-items/github/github-item-open-act'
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
  openAct: GitHubItemOpenAct | undefined
}) {
  const { workItem, repoPath, effectiveRepoId, detailsCacheKey, wakeOnOpen, openAct } = args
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

  const wakeNext = useRef(false)
  // The item's first pass spends its act, read or not; a remount finds it spent, another item leaves it.
  const claimOpenWake = useCallback(
    (): boolean =>
      openAct !== undefined &&
      workItem !== null &&
      isGitHubItemOpenActFor(openAct, workItem) &&
      useAppStore.getState().consumeGitHubOpenAct(openAct.act) &&
      wakeOnOpen,
    [openAct, wakeOnOpen, workItem]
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
