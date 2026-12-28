import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { markGitHubHostedReviewDraft } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  markGitHubHostedReviewReadyForReview,
  updateGitHubHostedReviewState
} from './hosted-review-github-actions'
import { markGitLabHostedReviewReadyForReview } from './hosted-review-gitlab-actions'
import {
  runPullRequestStatusChange,
  type PullRequestStatusTarget
} from './pull-request-status-change'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'
import type { HostedReviewWriteLock } from './use-hosted-review-write-lock'
import {
  classifyHostedReviewWriteFailure,
  toastHostedReviewWriteFailure
} from './hosted-review-write-failure'

type StatusWriteArgs = {
  review: HostedReviewActionInfo
  githubPR?: PRInfo | null
  repo: Repo
  isGitLab: boolean
}

function gitLabReviewTarget(repo: Repo, review: HostedReviewActionInfo) {
  return {
    api: gitLabApiFor({
      repoPath: repo.path,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
    }),
    args: {
      repoPath: repo.path,
      repoId: repo.id,
      iid: review.number,
      projectRef: review.gitlabProject
    }
  }
}

export function writeHostedReviewState(
  { review, githubPR, repo, isGitLab }: StatusWriteArgs,
  nextState: 'open' | 'closed'
) {
  if (!isGitLab) {
    return updateGitHubHostedReviewState({
      repo,
      prNumber: review.number,
      prRepo: githubPR?.prRepo ?? review.githubRepository ?? null,
      nextState
    })
  }
  const { api, args } = gitLabReviewTarget(repo, review)
  return nextState === 'closed' ? api.closeMR(args) : api.reopenMR(args)
}

export async function writeHostedReviewStatus(
  args: StatusWriteArgs,
  target: PullRequestStatusTarget
): Promise<{ ok: true } | { ok: false; error: string; errorCode?: string }> {
  const { review, githubPR, repo, isGitLab } = args
  const prRepo = githubPR?.prRepo ?? review.githubRepository
  const result =
    target === 'closed' || review.state === 'closed'
      ? await writeHostedReviewState(args, target === 'closed' ? 'closed' : 'open')
      : target === 'open'
        ? isGitLab
          ? await markGitLabHostedReviewReadyForReview({
              repo,
              mrNumber: review.number,
              projectRef: review.gitlabProject
            })
          : await markGitHubHostedReviewReadyForReview({
              repo,
              prNumber: review.number,
              prRepo: prRepo ?? null
            })
        : isGitLab
          ? await (({ api, args: targetArgs }) =>
              api.updateMR({ ...targetArgs, updates: { draft: true } }))(
              gitLabReviewTarget(repo, review)
            )
          : prRepo
            ? await markGitHubHostedReviewDraft(repo, {
                provider: 'github',
                number: review.number,
                prRepo: { ...prRepo, host: githubProjectHost(prRepo.host) }
              })
            : { ok: false as const, error: '' }
  if (result.ok) {
    return { ok: true }
  }
  const errorCode = 'errorCode' in result ? result.errorCode : undefined
  return {
    ok: false,
    error: codeHostErrorText(result) ?? '',
    ...(typeof errorCode === 'string' ? { errorCode } : {})
  }
}

/** The status change command: no confirmation, a pending target until the confirmed read lands. */
export function useHostedReviewStatusAction({
  review,
  githubPR,
  repo,
  isGitLab,
  reviewKey,
  statusPending,
  setStatusPending,
  blocked,
  lock,
  reviewLabel,
  onRefreshReview,
  setActionError
}: StatusWriteArgs & {
  reviewKey: string
  statusPending: PullRequestStatusTarget | null
  setStatusPending: (next: PullRequestStatusTarget | null) => void
  reviewLabel: string
  blocked: boolean
  lock: HostedReviewWriteLock
  onRefreshReview: () => Promise<boolean | void>
  setActionError: (message: string | null) => void
}) {
  const live = useRef<{
    mounted: boolean
    reviewKey: string
    handleSetStatus: ((target: PullRequestStatusTarget, stillAllowed: () => boolean) => void) | null
  }>({ mounted: true, reviewKey, handleSetStatus: null })
  useEffect(() => {
    const scope = live.current
    scope.mounted = true
    return () => {
      scope.mounted = false
    }
  }, [])
  const handleSetStatus = useCallback(
    async (target: PullRequestStatusTarget, stillAllowed: () => boolean) => {
      if (blocked || !lock.take()) {
        return
      }
      setActionError(null)
      const isSameReview = () => live.current.mounted && live.current.reviewKey === reviewKey
      const refresh = async () => (await onRefreshReview()) !== false
      const retryRead = () => void (isSameReview() && refresh())
      const retryWrite = () =>
        isSameReview() &&
        stillAllowed() &&
        void live.current.handleSetStatus?.(target, stillAllowed)
      const retryLabel = translate('pullRequestSidebar.retry', 'Retry')
      await runPullRequestStatusChange({
        target,
        write: () => writeHostedReviewStatus({ review, githubPR, repo, isGitLab }, target),
        refresh,
        // Key-bound via useStateByKey, so clearing on completion never leaks to or strands another review.
        setPending: setStatusPending,
        onWriteFailed: (failure) =>
          toastHostedReviewWriteFailure(
            translate('pullRequestSidebar.statusChangeFailed', "Couldn't change status"),
            classifyHostedReviewWriteFailure(failure, {
              reviewLabel,
              hostName: isGitLab ? 'GitLab' : 'GitHub'
            }),
            // A switched page has nothing to retry against, so its toast offers no dead button.
            isSameReview() ? retryWrite : null
          ),
        onReadFailed: () =>
          toast.error(
            translate('pullRequestSidebar.statusRefreshFailed', "Couldn't refresh status"),
            {
              action: isSameReview() ? { label: retryLabel, onClick: retryRead } : undefined
            }
          )
      }).finally(lock.release)
    },
    [
      blocked,
      githubPR,
      isGitLab,
      lock,
      onRefreshReview,
      repo,
      review,
      reviewKey,
      reviewLabel,
      setActionError,
      setStatusPending
    ]
  )
  useEffect(() => {
    live.current.reviewKey = reviewKey
    live.current.handleSetStatus = handleSetStatus
  })
  return { statusPending, handleSetStatus }
}
