import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { isFresh } from '@/store/github/cache/cache-policy'
import { githubPRCommentsCacheKey } from '@/store/github/comments/pr-comment-cache'
import { inflightCommentsRequests } from '@/store/github/requests/request-coordination'
import type { CheckDetailsReadOptions } from '../refresh/use-checks-list-state'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { loadGitLabJobLogDetails } from '@/runtime/repository-gitlab/gitlab-job-trace-client'
import { checksPanelLoadErrorMessage } from './checks-panel-forge-owner'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { ChecksPanelGroups } from '../panel/panel-groups'

type ReviewDataGroups = Pick<
  ChecksPanelGroups,
  'workspace' | 'panel' | 'commentsRead' | 'readTracking' | 'review' | 'eligibility' | 'activeRead'
>

export function useChecksPanelReviewData(groups: ReviewDataGroups) {
  const { workspace, commentsRead, readTracking, review, eligibility, activeRead } = groups
  const { branch, repo, activeWorktree } = workspace
  const { commentsLoaded, failCommentsRead, setComments, setCommentsLoading } = commentsRead
  const { gitLabProjectRefRef } = readTracking
  const { fetchPRCheckDetails, readPRComments: fetchPRComments } = appStoreActions
  const { activeGitLabReview, pr, prCacheKey, prNumber } = review
  const { commentsCacheKey, isGitHubPRCacheTarget } = eligibility
  const { isCurrentAsyncResult } = activeRead
  // GitHub comments reset only when the read below would read something else; each such change
  // reruns that read, so a reset never outlives it. GitLab comments belong to the checks timer.
  // No head SHA: a push keeps the same comments, and resetting them drops open replies and edits.
  const commentsReadIdentity = activeGitLabReview
    ? 'gitlab'
    : !isGitHubPRCacheTarget
      ? 'none'
      : JSON.stringify([
          repo ? getRepoExecutionHostId(repo) : null,
          checksPanelAsyncResultKey(prCacheKey, branch, prNumber, pr?.prRepo)
        ])
  const commentsLoadedRef = useRef(commentsLoaded)
  const commentsCacheKeyRef = useRef(commentsCacheKey)
  const isGitHubPRCacheTargetRef = useRef(isGitHubPRCacheTarget)
  const commentsReadIdentityRef = useRef(commentsReadIdentity)
  const { commentsLoadingGenerationRef } = commentsRead
  useEffect(() => {
    commentsLoadedRef.current = commentsLoaded
    commentsCacheKeyRef.current = commentsCacheKey
    isGitHubPRCacheTargetRef.current = isGitHubPRCacheTarget
    commentsReadIdentityRef.current = commentsReadIdentity
  })
  useEffect(() => {
    commentsLoadingGenerationRef.current += 1
  }, [commentsLoadingGenerationRef, commentsReadIdentity])
  const fetchComments = useCallback(
    async ({
      force = false,
      prNumberOverride,
      prRepoOverride,
      userRefresh = false
    }: {
      force?: boolean
      prNumberOverride?: number | null
      prRepoOverride?: PRInfo['prRepo'] | null
      /** A follow-up to a write: it must not be answered by a read begun before the write. */
      userRefresh?: boolean
    } = {}) => {
      const targetPRNumber = prNumberOverride ?? prNumber
      const targetPRRepo = prRepoOverride ?? pr?.prRepo
      if (
        !repo ||
        !targetPRNumber ||
        (prNumberOverride == null && !isGitHubPRCacheTargetRef.current)
      ) {
        return
      }
      const readIdentityAtStart = commentsReadIdentityRef.current
      const targetCacheKey =
        prNumberOverride == null && prRepoOverride == null
          ? commentsCacheKeyRef.current
          : githubPRCommentsCacheKey(repo, targetPRNumber, targetPRRepo)
      const cached =
        prNumberOverride == null && prRepoOverride == null && commentsCacheKeyRef.current
          ? useAppStore.getState().commentsCache[commentsCacheKeyRef.current]
          : undefined
      const hasInflightComments =
        prNumberOverride == null &&
        prRepoOverride == null &&
        Boolean(
          commentsCacheKeyRef.current && inflightCommentsRequests.has(commentsCacheKeyRef.current)
        )
      const willHitFreshCache = !force && !userRefresh && !hasInflightComments && isFresh(cached)
      const startedLoading = !commentsLoadedRef.current || !willHitFreshCache
      let loadingGeneration: number | null = null
      if (startedLoading) {
        loadingGeneration = commentsLoadingGenerationRef.current + 1
        commentsLoadingGenerationRef.current = loadingGeneration
        setCommentsLoading(true)
      }
      try {
        const requestKey = checksPanelAsyncResultKey(
          prCacheKey,
          branch,
          targetPRNumber,
          targetPRRepo,
          pr?.headSha
        )
        const result = await fetchPRComments(repo.path, targetPRNumber, {
          force,
          repoId: repo.id,
          repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
          prRepo: targetPRRepo,
          ...(userRefresh ? { userRefresh: true, wakeWslDistro: true } : {})
        })
        if (!isCurrentAsyncResult(requestKey)) {
          return
        }
        const preserveCurrent =
          Boolean(targetCacheKey) && targetCacheKey === commentsCacheKeyRef.current
        if (result === null) {
          failCommentsRead({ cacheKey: targetCacheKey, preserveCurrent })
        } else {
          setComments(result)
        }
      } catch (err) {
        if (
          !isCurrentAsyncResult(
            checksPanelAsyncResultKey(prCacheKey, branch, targetPRNumber, targetPRRepo, pr?.headSha)
          )
        ) {
          return
        }
        console.warn('Failed to fetch PR comments:', err)
        const preserveCurrent =
          Boolean(targetCacheKey) && targetCacheKey === commentsCacheKeyRef.current
        failCommentsRead({
          cacheKey: targetCacheKey,
          error: checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo)),
          preserveCurrent
        })
      } finally {
        if (
          loadingGeneration !== null &&
          commentsLoadingGenerationRef.current === loadingGeneration &&
          commentsReadIdentityRef.current === readIdentityAtStart
        ) {
          setCommentsLoading(false)
        }
      }
    },
    [
      repo,
      prNumber,
      commentsLoadingGenerationRef,
      pr?.headSha,
      pr?.prRepo,
      prCacheKey,
      fetchPRComments,
      branch,
      isCurrentAsyncResult,
      setCommentsLoading,
      setComments,
      failCommentsRead
    ]
  )

  const handleLoadCheckDetails = useCallback(
    (check: PRCheckDetail, options?: CheckDetailsReadOptions) => {
      if (!repo) {
        return Promise.resolve(null)
      }
      if (check.gitlabJobId) {
        return loadGitLabJobLogDetails({
          repoPath: repo.path,
          repoId: repo.id,
          repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
          check,
          projectRef: gitLabProjectRefRef.current
        })
      }
      return fetchPRCheckDetails(
        repo.path,
        {
          checkRunId: check.checkRunId,
          workflowRunId: check.workflowRunId,
          checkName: check.name,
          url: check.url,
          prRepo: pr?.prRepo ?? null
        },
        {
          repoId: repo.id,
          repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
          ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
        }
      )
    },
    [fetchPRCheckDetails, pr?.prRepo, repo, activeWorktree, gitLabProjectRefRef]
  )

  useCommentsCacheSeedAndSync(groups, commentsReadIdentity)

  // Read the ref at call time because async MR fetches can fill it after render.
  const getGitLabProjectRef = useCallback(() => gitLabProjectRefRef.current, [gitLabProjectRefRef])

  useGitHubPRCommentsEffects(
    groups,
    commentsLoadedRef,
    commentsCacheKeyRef,
    commentsLoadingGenerationRef,
    fetchComments
  )
  return { fetchComments, handleLoadCheckDetails, getGitLabProjectRef }
}

function readSeededCommentsCache(cacheKey: string): PRComment[] | null | undefined {
  return useAppStore.getState().commentsCache[cacheKey]?.data
}

function useCommentsCacheSeedAndSync(
  { panel, commentsRead, review, eligibility }: ReviewDataGroups,
  commentsReadIdentity: string
): void {
  const { isPanelVisible } = panel
  const { setComments, setCommentsLoading } = commentsRead
  const { activeGitLabReview } = review
  const { cachedComments, commentsCacheKey } = eligibility
  const [readCommentsIdentity, setReadCommentsIdentity] = useState<string | null>(null)
  if (readCommentsIdentity !== commentsReadIdentity) {
    const initialMount = readCommentsIdentity === null
    setReadCommentsIdentity(commentsReadIdentity)
    if (!activeGitLabReview) {
      const seededComments = commentsCacheKey
        ? readSeededCommentsCache(commentsCacheKey)
        : undefined
      if (!initialMount || seededComments !== undefined) {
        setComments(seededComments)
      }
      if (!initialMount) {
        setCommentsLoading(false)
      }
    }
  }
  const lastSyncedRef = useRef<{ key: string; data: PRComment[] | null | undefined }>({
    key: commentsCacheKey,
    data: activeGitLabReview ? undefined : cachedComments
  })
  useEffect(() => {
    if (
      !isPanelVisible ||
      activeGitLabReview ||
      !commentsCacheKey ||
      cachedComments === undefined
    ) {
      return
    }
    const prev = lastSyncedRef.current
    lastSyncedRef.current = { key: commentsCacheKey, data: cachedComments }
    if (prev.key === commentsCacheKey && prev.data === cachedComments) {
      return
    }
    setComments(cachedComments)
  }, [isPanelVisible, activeGitLabReview, commentsCacheKey, cachedComments, setComments])
}

function useGitHubPRCommentsEffects(
  { workspace, panel, commentsRead, review, eligibility, activeRead }: ReviewDataGroups,
  commentsLoadedRef: RefObject<boolean>,
  commentsCacheKeyRef: RefObject<string>,
  commentsLoadingGenerationRef: RefObject<number>,
  fetchComments: (options?: { force?: boolean; userRefresh?: boolean }) => Promise<void>
): void {
  const { branch, repo } = workspace
  const { isPanelVisible } = panel
  const { failCommentsRead, setComments, setCommentsLoading } = commentsRead
  const { activeGitLabReview, pr, prCacheKey, prNumber } = review
  const { isGitHubPRCacheTarget } = eligibility
  const { isCurrentAsyncResult } = activeRead
  const { readPRComments: fetchPRComments } = appStoreActions
  useEffect(() => {
    if (activeGitLabReview) {
      return
    }
    if (!repo || !prNumber || !isGitHubPRCacheTarget) {
      setComments(undefined)
      return
    }
    if (!isPanelVisible) {
      commentsLoadingGenerationRef.current += 1
      setCommentsLoading(false)
      return
    }
    let cancelled = false
    const requestKey = checksPanelAsyncResultKey(
      prCacheKey,
      branch,
      prNumber,
      pr?.prRepo,
      pr?.headSha
    )
    const targetCacheKey = commentsCacheKeyRef.current
    const cached = targetCacheKey ? useAppStore.getState().commentsCache[targetCacheKey] : undefined
    const hasInflightComments = Boolean(
      targetCacheKey && inflightCommentsRequests.has(targetCacheKey)
    )
    const startedLoading = !commentsLoadedRef.current || !isFresh(cached) || hasInflightComments
    let loadingGeneration: number | null = null
    if (startedLoading) {
      loadingGeneration = commentsLoadingGenerationRef.current + 1
      commentsLoadingGenerationRef.current = loadingGeneration
      setCommentsLoading(true)
    }
    const clearLoading = () => {
      if (
        loadingGeneration !== null &&
        commentsLoadingGenerationRef.current === loadingGeneration
      ) {
        setCommentsLoading(false)
      }
    }
    void fetchPRComments(repo.path, prNumber, {
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      prRepo: pr?.prRepo
    }).then(
      (result) => {
        if (!cancelled && isCurrentAsyncResult(requestKey)) {
          if (result === null) {
            failCommentsRead({ cacheKey: targetCacheKey })
          } else {
            setComments(result)
          }
          clearLoading()
        }
      },
      (err: unknown) => {
        if (!cancelled && isCurrentAsyncResult(requestKey)) {
          failCommentsRead({
            cacheKey: targetCacheKey,
            error: checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo))
          })
          clearLoading()
        }
      }
    )
    return () => {
      cancelled = true
      clearLoading()
    }
  }, [
    activeGitLabReview,
    isGitHubPRCacheTarget,
    repo,
    prNumber,
    pr?.headSha,
    pr?.prRepo,
    prCacheKey,
    branch,
    isPanelVisible,
    fetchPRComments,
    isCurrentAsyncResult,
    setComments,
    failCommentsRead,
    setCommentsLoading,
    commentsCacheKeyRef,
    commentsLoadedRef,
    commentsLoadingGenerationRef
  ])

  useEffect(() => {
    if (activeGitLabReview || !isGitHubPRCacheTarget || !repo || !prNumber || !isPanelVisible) {
      return undefined
    }
    return window.api.gh.onWorkItemMutated((payload) => {
      const sameRepo =
        payload.repoId != null ? payload.repoId === repo.id : payload.repoPath === repo.path
      if (!sameRepo || payload.type !== 'pr' || payload.number !== prNumber) {
        return
      }
      void fetchComments({ force: true, userRefresh: true })
    })
  }, [activeGitLabReview, isGitHubPRCacheTarget, fetchComments, isPanelVisible, prNumber, repo])
}

export type ChecksPanelReviewDataState = ReturnType<typeof useChecksPanelReviewData>
