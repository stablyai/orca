import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { markGitHubHostedReviewDraft } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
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

type StatusWriteArgs = {
  review: HostedReviewActionInfo
  githubPR?: PRInfo | null
  repo: Repo
  isGitLab: boolean
}

export function writeHostedReviewState(
  { review, githubPR, repo, isGitLab }: StatusWriteArgs,
  nextState: 'open' | 'closed'
) {
  if (!isGitLab) {
    return updateGitHubHostedReviewState({
      repo,
      prNumber: review.number,
      prRepo: githubPR?.prRepo ?? null,
      nextState
    })
  }
  const api = gitLabApiFor({
    repoPath: repo.path,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
  })
  const args = {
    repoPath: repo.path,
    repoId: repo.id,
    iid: review.number,
    projectRef: review.gitlabProject
  }
  return nextState === 'closed' ? api.closeMR(args) : api.reopenMR(args)
}

async function writeHostedReviewStatus(
  args: StatusWriteArgs,
  target: PullRequestStatusTarget
): Promise<{ ok: true } | { ok: false; error: string }> {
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
          ? await gitLabApiFor({
              repoPath: repo.path,
              repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
            }).updateMR({
              repoPath: repo.path,
              repoId: repo.id,
              iid: review.number,
              projectRef: review.gitlabProject,
              updates: { draft: true }
            })
          : prRepo
            ? await markGitHubHostedReviewDraft(repo, {
                provider: 'github',
                number: review.number,
                prRepo: { ...prRepo, host: githubProjectHost(prRepo.host) }
              })
            : { ok: false as const, error: '' }
  return result.ok ? { ok: true } : { ok: false, error: codeHostErrorText(result) ?? '' }
}

/** The Status row's single command: no confirmation, a pending target until the confirmed read lands. */
export function useHostedReviewStatusAction({
  review,
  githubPR,
  repo,
  isGitLab,
  blocked,
  statusBusy,
  onRefreshReview,
  setActionError
}: StatusWriteArgs & {
  blocked: boolean
  statusBusy: React.MutableRefObject<boolean>
  onRefreshReview: () => Promise<boolean | void>
  setActionError: (message: string | null) => void
}) {
  const [statusPending, setStatusPending] = useState<PullRequestStatusTarget | null>(null)
  const live = useRef({ mounted: true, handleSetStatus: null as null | typeof handleSetStatus })
  useEffect(() => {
    const scope = live.current
    scope.mounted = true
    return () => {
      scope.mounted = false
    }
  }, [])
  const handleSetStatus = useCallback(
    async (target: PullRequestStatusTarget, stillAllowed: () => boolean) => {
      if (statusBusy.current || blocked) {
        return
      }
      statusBusy.current = true
      setActionError(null)
      const refresh = async () => (await onRefreshReview()) !== false
      const retryRead = () => void (live.current.mounted && refresh())
      const retryWrite = () =>
        live.current.mounted &&
        stillAllowed() &&
        void live.current.handleSetStatus?.(target, stillAllowed)
      const retryLabel = translate('pullRequestSidebar.retry', 'Retry')
      try {
        await runPullRequestStatusChange({
          target,
          write: () => writeHostedReviewStatus({ review, githubPR, repo, isGitLab }, target),
          refresh,
          setPending: (next) => live.current.mounted && setStatusPending(next),
          onWriteFailed: (message) =>
            toast.error(
              translate('pullRequestSidebar.statusChangeFailed', "Couldn't change status"),
              {
                description: message ?? undefined,
                // A switched page has nothing to retry against, so its toast offers no dead button.
                action: live.current.mounted
                  ? { label: retryLabel, onClick: retryWrite }
                  : undefined
              }
            ),
          onReadFailed: () =>
            toast.error(
              translate('pullRequestSidebar.statusRefreshFailed', "Couldn't refresh status"),
              {
                action: live.current.mounted ? { label: retryLabel, onClick: retryRead } : undefined
              }
            )
        })
      } finally {
        statusBusy.current = false
      }
    },
    [blocked, githubPR, isGitLab, onRefreshReview, repo, review, setActionError, statusBusy]
  )
  live.current.handleSetStatus = handleSetStatus
  return { statusPending, handleSetStatus }
}
