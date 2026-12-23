import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { withGitHubCheckDetailsTimeout } from '@/runtime/repository-github/github-check-details-timeout'
import { createRuntimeRpcAbortError } from '@/runtime/rpc/calls/abortable-runtime-environment-call'
import { normalizeCheckRunDetailsLogTails } from '@/lib/source-control/checks/check-run-details-log-normalization'
import {
  GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE,
  isGitHubCheckDetailsTimeout
} from '../../../../../shared/github/checks/check-details-deadline'
import {
  beginGitHubChecksTabDetails,
  settleGitHubChecksTabDetails,
  type CheckDetailsLoadState,
  type GitHubChecksTabState
} from '@/components/github/github-checks-tab-state'
import {
  getGitHubRuntimeRepoId,
  type GitHubRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import { translate } from '@/i18n/i18n'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

export function requestPullRequestCheckDetails(args: {
  canUseChecksRepoContext: boolean
  check: PRCheckDetail
  key: string
  nextCheckDetailsRequestIdRef: { current: number }
  mountedRef: { current: boolean }
  setChecksState: (updater: (current: GitHubChecksTabState) => GitHubChecksTabState) => void
  runtimeHost: GitHubRuntimeHost | null
  sourceContext?: TaskSourceContext | null
  repoId: string | null
  repoPath: string | null
  item: GitHubWorkItem
  prRepo: GitHubOwnerRepo | null
}): void {
  if (
    !args.canUseChecksRepoContext ||
    (!args.check.checkRunId && !args.check.workflowRunId && !args.check.url)
  ) {
    return
  }
  const requestId = ++args.nextCheckDetailsRequestIdRef.current
  const commit = (next: Omit<CheckDetailsLoadState, 'requestId'>): void => {
    if (!args.mountedRef.current) {
      return
    }
    args.setChecksState((current) =>
      settleGitHubChecksTabDetails(current, args.key, requestId, next)
    )
  }
  args.setChecksState((current) => beginGitHubChecksTabDetails(current, args.key, requestId))
  const detailsRequest = withGitHubCheckDetailsTimeout((signal) =>
    args.runtimeHost
      ? callRuntimeRpc<Awaited<ReturnType<typeof window.api.gh.prCheckDetails>>>(
          { kind: 'environment', environmentId: args.runtimeHost.environmentId },
          'github.prCheckDetails',
          {
            repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
            checkRunId: args.check.checkRunId,
            workflowRunId: args.check.workflowRunId,
            checkName: args.check.name,
            url: args.check.url,
            prRepo: args.prRepo,
            // Only a click or Retry asks: the user's act may start a stopped WSL distro.
            wakeWslDistro: true
          },
          { timeoutMs: 30_000, signal }
        )
      : window.api.gh.prCheckDetails({
          repoPath: args.repoPath ?? '',
          repoId: args.repoId ?? undefined,
          sourceContext: args.sourceContext,
          checkRunId: args.check.checkRunId,
          workflowRunId: args.check.workflowRunId,
          checkName: args.check.name,
          url: args.check.url,
          prRepo: args.prRepo,
          wakeWslDistro: true
        })
  )
  void detailsRequest
    .then((rawDetails) => {
      const details = normalizeCheckRunDetailsLogTails(rawDetails)
      commit({
        loading: false,
        details,
        error: details
          ? null
          : translate(
              'auto.components.PullRequestPage.6b1d5ee3e4',
              'No inline details are available for this check.'
            )
      })
    })
    .catch((err) => {
      const timeoutMessage = translate(
        'auto.runtime.githubCheckDetailsTimeout.timedOut',
        GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE
      )
      const isTimeout =
        isGitHubCheckDetailsTimeout(err) || (err instanceof Error && err.message === timeoutMessage)
      commit({
        loading: false,
        details: null,
        error: isTimeout
          ? timeoutMessage
          : err instanceof Error && err.name === 'AbortError'
            ? createRuntimeRpcAbortError().message
            : translate(
                'auto.components.PullRequestPage.e04c027d98',
                'Failed to load check details.'
              )
      })
    })
}
