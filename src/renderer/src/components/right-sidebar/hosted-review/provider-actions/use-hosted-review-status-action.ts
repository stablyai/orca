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
  const writeDraft = () => {
    if (isGitLab) {
      const { api, args: targetArgs } = gitLabReviewTarget(repo, review)
      return api.updateMR({ ...targetArgs, updates: { draft: true } })
    }
    return prRepo
      ? markGitHubHostedReviewDraft(repo, {
          provider: 'github',
          number: review.number,
          prRepo: { ...prRepo, host: githubProjectHost(prRepo.host) }
        })
      : Promise.resolve({ ok: false as const, error: '' })
  }
  const result =
    target === 'closed' || review.state === 'closed'
      ? await writeHostedReviewState(args, target === 'closed' ? 'closed' : 'open')
      : target === 'open'
        ? await (isGitLab
            ? markGitLabHostedReviewReadyForReview({
                repo,
                mrNumber: review.number,
                projectRef: review.gitlabProject
              })
            : markGitHubHostedReviewReadyForReview({
                repo,
                prNumber: review.number,
                prRepo: prRepo ?? null
              }))
        : await writeDraft()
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

/** Runs one locked status change, offering Retry only after recovery read and lock release. */
export async function executeHostedReviewStatusAction(args: {
  target: PullRequestStatusTarget
  blocked: boolean
  lock: Pick<HostedReviewWriteLock, 'take' | 'release'>
  isSameReview: () => boolean
  stillAllowed: () => boolean
  retryAction: () => void
  write: () => Promise<{ ok: true } | { ok: false; error: string; errorCode?: string }>
  refresh: () => Promise<boolean | void>
  setPending: (next: PullRequestStatusTarget | null) => void
  setActionError: (message: string | null) => void
  reviewLabel: string
  hostName: string
}): Promise<'blocked' | 'confirmed' | 'write-failed' | 'read-failed'> {
  if (args.blocked || !args.lock.take()) {
    return 'blocked'
  }
  args.setActionError(null)
  const refresh = (): Promise<boolean> =>
    args.refresh().then(
      (ok) => ok !== false,
      () => false
    )
  const retryRead = async (): Promise<void> => {
    if (!args.isSameReview() || !args.lock.take()) {
      return
    }
    if (!(await refresh().finally(args.lock.release))) {
      reportReadFailed()
    }
  }
  const reportReadFailed = (): void => {
    toast.error(translate('pullRequestSidebar.statusRefreshFailed', "Couldn't refresh status"), {
      action: args.isSameReview()
        ? { label: translate('pullRequestSidebar.retry', 'Retry'), onClick: () => void retryRead() }
        : undefined
    })
  }
  return runPullRequestStatusChange({
    target: args.target,
    write: args.write,
    refresh,
    setPending: args.setPending,
    release: args.lock.release,
    onWriteFailed: (failure) =>
      toastHostedReviewWriteFailure(
        translate('pullRequestSidebar.statusChangeFailed', "Couldn't change status"),
        classifyHostedReviewWriteFailure(failure, {
          reviewLabel: args.reviewLabel,
          hostName: args.hostName
        }),
        args.isSameReview() && args.stillAllowed()
          ? () => args.isSameReview() && args.stillAllowed() && args.retryAction()
          : null
      ),
    onReadFailed: reportReadFailed
  })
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
      await executeHostedReviewStatusAction({
        target,
        blocked,
        lock,
        isSameReview: () => live.current.mounted && live.current.reviewKey === reviewKey,
        stillAllowed,
        retryAction: () => void live.current.handleSetStatus?.(target, stillAllowed),
        write: () => writeHostedReviewStatus({ review, githubPR, repo, isGitLab }, target),
        refresh: onRefreshReview,
        setPending: setStatusPending,
        setActionError,
        reviewLabel,
        hostName: isGitLab ? 'GitLab' : 'GitHub'
      })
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
