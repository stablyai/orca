import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { githubPRCommentsCacheKey } from '@/store/github/comments/pr-comment-cache'
import { useCallback } from 'react'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { ChecksPanelGroups } from '../panel/panel-groups'

function settleLinkedPRCommentsRead({
  failCommentsRead,
  setComments,
  repo,
  refreshedPR,
  currentCommentsCacheKey,
  result,
  error
}: {
  failCommentsRead: ChecksPanelGroups['commentsRead']['failCommentsRead']
  setComments: ChecksPanelGroups['commentsRead']['setComments']
  repo: NonNullable<ChecksPanelGroups['workspace']['repo']>
  refreshedPR: PRInfo
  currentCommentsCacheKey: string
  result?: PRComment[] | null
  error?: unknown
}): void {
  if (error === undefined && result !== null && result !== undefined) {
    setComments(result)
    return
  }
  const cacheKey = githubPRCommentsCacheKey(repo, refreshedPR.number, refreshedPR.prRepo)
  failCommentsRead({
    cacheKey,
    ...(error !== undefined
      ? { error: checksPanelLoadErrorMessage(error, getRepoExecutionHostId(repo)) }
      : {}),
    preserveCurrent: cacheKey === currentCommentsCacheKey
  })
}

/** Reloads the panel for a GitHub PR the user just linked, before React sees the new link. */
export function useLinkedGitHubPullRequestRefresh({
  workspace,
  panel,
  checksRead,
  commentsRead,
  readTracking,
  review,
  eligibility,
  activeRead
}: Pick<
  ChecksPanelGroups,
  | 'workspace'
  | 'panel'
  | 'checksRead'
  | 'commentsRead'
  | 'readTracking'
  | 'review'
  | 'eligibility'
  | 'activeRead'
>) {
  const { activeWorktree, activeWorktreeId, branch, repo } = workspace
  const { panelContextKey, panelContextKeyRef } = panel
  const { setChecks, setChecksError, setChecksLoading } = checksRead
  const { failCommentsRead, setComments, setCommentsError, setCommentsLoading } = commentsRead
  const { asyncResultKeyRef } = readTracking
  const {
    fetchHostedReviewForBranch,
    fetchPRChecks,
    readPRComments: fetchPRComments,
    fetchPRForBranch
  } = appStoreActions
  const { linkedAzureDevOpsPR, linkedBitbucketPR, linkedGiteaPR, linkedGitLabMR, prCacheKey } =
    review
  const { commentsCacheKey } = eligibility
  const { isCurrentAsyncResult, stateRequestKey } = activeRead
  // Read outside the callback so its deps name exactly what it uses.
  const activeWorktreeHead = activeWorktree?.head ?? null
  return useCallback(
    async (linkedPRNumber: number): Promise<void> => {
      if (!repo || !branch) {
        return
      }
      const requestContextKey = panelContextKey
      const isCurrentRequestContext = (): boolean =>
        panelContextKeyRef.current === requestContextKey
      if (!isCurrentRequestContext()) {
        return
      }
      // Keep current results: a newly linked PR changes the read identity, and the section owners
      // reset and re-read; clearing here would strand them if this action is superseded.
      setChecksLoading(true)
      setCommentsLoading(true)
      let requestKey: string | null = null
      await runWithFinally(
        async () => {
          try {
            const refreshedPR = await fetchPRForBranch(repo.path, branch, {
              force: true,
              repoId: repo.id,
              repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
              worktreeId: activeWorktreeId ?? undefined,
              linkedPRNumber,
              userRefresh: true
            })
            if (!isCurrentRequestContext()) {
              return
            }
            await refreshHostedReviewCard(fetchHostedReviewForBranch, {
              repoPath: repo.path,
              repoId: repo.id,
              repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
              branch,
              currentHeadOid: activeWorktreeHead,
              linkedGitHubPR: linkedPRNumber,
              userRefresh: true,
              linkedGitLabMR,
              linkedBitbucketPR,
              linkedAzureDevOpsPR,
              linkedGiteaPR
            }).catch(() => null)
            if (!isCurrentRequestContext()) {
              return
            }
            if (!refreshedPR) {
              if (isCurrentAsyncResult(stateRequestKey)) {
                const message = translate(
                  'checksPanel.linkedReviewUnavailable',
                  'Could not load the linked pull request.'
                )
                setChecksError(message)
                setCommentsError(message)
              }
              return
            }
            const refreshedRequestKey = checksPanelAsyncResultKey(
              prCacheKey,
              branch,
              refreshedPR.number,
              refreshedPR.prRepo,
              refreshedPR.headSha
            )
            requestKey = refreshedRequestKey
            if (!isCurrentRequestContext()) {
              return
            }
            asyncResultKeyRef.current = refreshedRequestKey
            await Promise.all([
              fetchPRChecks(
                repo.path,
                refreshedPR.number,
                branch,
                refreshedPR.headSha,
                refreshedPR.prRepo,
                {
                  force: true,
                  repoId: repo.id,
                  repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
                  throwOnError: true,
                  wakeWslDistro: true,
                  userRefresh: true
                }
              )
                .then(
                  (result) => {
                    if (isCurrentAsyncResult(refreshedRequestKey)) {
                      setChecks(result)
                    }
                  },
                  (err) => {
                    if (!isCurrentAsyncResult(refreshedRequestKey)) {
                      return
                    }
                    console.warn('Failed to fetch PR checks:', err)
                    setChecksError(checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo)))
                  }
                )
                .finally(() => {
                  if (isCurrentAsyncResult(refreshedRequestKey)) {
                    setChecksLoading(false)
                  }
                }),
              fetchPRComments(repo.path, refreshedPR.number, {
                force: true,
                repoId: repo.id,
                repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
                prRepo: refreshedPR.prRepo,
                userRefresh: true,
                wakeWslDistro: true
              })
                .then(
                  (result) => {
                    if (isCurrentAsyncResult(refreshedRequestKey)) {
                      settleLinkedPRCommentsRead({
                        failCommentsRead,
                        setComments,
                        repo,
                        refreshedPR,
                        currentCommentsCacheKey: commentsCacheKey,
                        result
                      })
                    }
                  },
                  (err) => {
                    if (!isCurrentAsyncResult(refreshedRequestKey)) {
                      return
                    }
                    console.warn('Failed to fetch PR comments:', err)
                    settleLinkedPRCommentsRead({
                      failCommentsRead,
                      setComments,
                      repo,
                      refreshedPR,
                      currentCommentsCacheKey: commentsCacheKey,
                      error: err
                    })
                  }
                )
                .finally(() => {
                  if (isCurrentAsyncResult(refreshedRequestKey)) {
                    setCommentsLoading(false)
                  }
                })
            ])
          } catch (err) {
            if (isCurrentRequestContext() && isCurrentAsyncResult(requestKey ?? stateRequestKey)) {
              console.warn('Failed to refresh linked GitHub PR:', err)
              const message = checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo))
              setChecksError(message)
              setCommentsError(message)
            }
          }
        },
        () => {
          if (requestKey === null && isCurrentRequestContext()) {
            setChecksLoading(false)
            setCommentsLoading(false)
          }
          if (requestKey !== null && isCurrentAsyncResult(requestKey)) {
            setChecksLoading(false)
            setCommentsLoading(false)
          }
        }
      )
    },
    [
      activeWorktreeHead,
      activeWorktreeId,
      branch,
      fetchHostedReviewForBranch,
      fetchPRChecks,
      fetchPRComments,
      fetchPRForBranch,
      isCurrentAsyncResult,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitLabMR,
      panelContextKey,
      prCacheKey,
      repo,
      setChecksLoading,
      asyncResultKeyRef,
      setCommentsLoading,
      setChecks,
      setChecksError,
      panelContextKeyRef,
      commentsCacheKey,
      failCommentsRead,
      setComments,
      setCommentsError,
      stateRequestKey
    ]
  )
}
