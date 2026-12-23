import { useEffect, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import {
  getReadonlyWorkspaceAttachments,
  hasWorkspaceAttachments
} from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'
import { findReviewReferenceRequest } from './worktree-card-current-review'
import { useWslHostOffForRepo } from './use-wsl-host-off-review'
import {
  getWorkspaceReferenceRequest,
  getWorkspaceReferenceRuntimeVersion,
  matchWorkspaceReferenceReview,
  type WorkspaceReferenceDetailsMap
} from './workspace-reference-details'
import {
  getWorkspaceReferenceLookup,
  readWorkspaceReferenceDetails,
  WORKSPACE_REFERENCE_CACHES
} from './workspace-reference-detail-read'

type ReferenceRequest = ReturnType<typeof getWorkspaceReferenceRequest> & {
  knownProvider: WorktreeCardPrDisplay['provider'] | undefined
}

type RawEntryReader = NonNullable<ReturnType<typeof getWorkspaceReferenceLookup>>['getRawEntry']

const EMPTY_REQUESTS: readonly ReferenceRequest[] = []
const EMPTY_CACHE_READS: readonly (RawEntryReader | undefined)[] = []
const EMPTY_CACHE_VALUES: readonly unknown[] = []
const EMPTY_REFERENCE_DETAILS: WorkspaceReferenceDetailsMap = {}
const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

export function useWorkspaceReferenceDetails(
  workspace: Worktree,
  repo: Repo | undefined,
  review: WorktreeCardPrDisplay | null,
  hoverOpen: boolean
): WorkspaceReferenceDetailsMap {
  const hasReferences = hasWorkspaceAttachments(workspace)
  const runtimeVersion = hasReferences ? getWorkspaceReferenceRuntimeVersion(workspace, repo) : ''
  // Its WSL host is off: show what is cached as last known, and don't ask the host.
  const hostOff = useWslHostOffForRepo(hasReferences ? repo : undefined)
  const requests = useMemo((): readonly ReferenceRequest[] => {
    const attachments = getReadonlyWorkspaceAttachments(workspace)
    if (attachments.length === 0) {
      return EMPTY_REQUESTS
    }
    const knownProvider = review?.state ? review.provider : undefined
    return attachments.map((item) => ({
      ...getWorkspaceReferenceRequest(item, workspace, repo, runtimeVersion),
      knownProvider
    }))
  }, [workspace, repo, runtimeVersion, review?.state, review?.provider])
  const cacheReads = useMemo((): readonly (RawEntryReader | undefined)[] => {
    if (requests.length === 0) {
      return EMPTY_CACHE_READS
    }
    const state = getAppStoreState()
    return requests.map((request) => getWorkspaceReferenceLookup(request, state)?.getRawEntry)
  }, [requests])
  const cacheValues = useAppStoreFieldsWhen(
    cacheReads.length > 0,
    WORKSPACE_REFERENCE_CACHES,
    useShallow((state) => cacheReads.map((read) => read?.(state))),
    EMPTY_CACHE_VALUES
  )
  useEffect(() => {
    if (!hoverOpen || hostOff || requests.length === 0) {
      return
    }
    const controller = new AbortController()
    for (const request of requests) {
      void readWorkspaceReferenceDetails(request, controller.signal).catch(() => {})
    }
    return () => controller.abort()
  }, [requests, hoverOpen, hostOff])
  if (requests.length === 0) {
    return EMPTY_REFERENCE_DETAILS
  }
  const reviewRequest = findReviewReferenceRequest(requests, review)
  const result: Record<string, WorkspaceReferenceDetailsMap[string]> = {}
  for (const [index, request] of requests.entries()) {
    const entry = cacheValues[index]
      ? getWorkspaceReferenceLookup(request, getAppStoreState())?.getEntry()
      : undefined
    // `review` is already the most current read of its PR, so its link shows the same one.
    const current =
      reviewRequest === request && review?.url
        ? { title: review.title, url: review.url, review }
        : undefined
    result[getWorkspaceAttachmentKey(request.item)] = entry
      ? entry.data
        ? { ...(current ?? entry.data), stale: entry.stale || hostOff }
        : entry.bitbucketReadinessFailure &&
            matchWorkspaceReferenceReview(request.item, {
              provider: 'bitbucket',
              number: entry.bitbucketReadinessFailure.reviewNumber,
              url: entry.bitbucketReadinessFailure.reviewUrl,
              title: ''
            })
          ? {
              title: current?.title ?? request.item.title ?? '',
              url: entry.bitbucketReadinessFailure.reviewUrl,
              stale: true
            }
          : undefined
      : current && { ...current, stale: true }
  }
  return result
}
