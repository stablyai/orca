import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { notifyWorkItemDetailsMutation } from './github-work-item-comment-mutations'

/** Which pull request to merge, and the host that asks GitHub to. */
export type PullRequestMergeAddress = {
  target: RuntimeClientTarget
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubRepositoryIdentity | null
}

/** `expectedHeadSha`: the head the user saw; the host refuses the merge if GitHub's has moved past it. */
export function requestPullRequestMerge(
  { target, item, repoPath, repoId, sourceContext, prRepo }: PullRequestMergeAddress,
  merge: { method: GitHubPRMergeMethod; expectedHeadSha: string | null }
): ReturnType<typeof window.api.gh.mergePR> {
  return target.kind === 'environment'
    ? callRuntimeRpc(
        target,
        'github.mergePR',
        {
          repo: getGitHubRuntimeRepoId(sourceContext, repoId ?? item.repoId),
          prNumber: item.number,
          method: merge.method,
          prRepo,
          expectedHeadSha: merge.expectedHeadSha
        },
        { timeoutMs: 30_000 }
      )
    : window.api.gh.mergePR({
        repoPath: repoPath ?? '',
        repoId: repoId ?? undefined,
        sourceContext,
        prNumber: item.number,
        method: merge.method,
        prRepo,
        expectedHeadSha: merge.expectedHeadSha
      })
}

export function requestPullRequestAutoMerge(
  { target, item, repoPath, repoId, sourceContext, prRepo }: PullRequestMergeAddress,
  autoMerge: { enabled: boolean; method: GitHubPRMergeMethod | undefined }
): ReturnType<typeof window.api.gh.setPRAutoMerge> {
  return target.kind === 'environment'
    ? callRuntimeRpc(
        target,
        'github.setPRAutoMerge',
        {
          repo: getGitHubRuntimeRepoId(sourceContext, repoId ?? item.repoId),
          prNumber: item.number,
          enabled: autoMerge.enabled,
          method: autoMerge.method,
          prRepo
        },
        { timeoutMs: 30_000 }
      )
    : window.api.gh.setPRAutoMerge({
        repoPath: repoPath ?? '',
        repoId: repoId ?? undefined,
        sourceContext,
        prNumber: item.number,
        enabled: autoMerge.enabled,
        method: autoMerge.method,
        prRepo
      })
}

/** Tells this app's other windows about a change another host made; the local host announces its own. */
export function notifyRemotePullRequestChange({
  target,
  item,
  repoPath,
  sourceContext
}: PullRequestMergeAddress): void {
  if (target.kind === 'environment') {
    notifyWorkItemDetailsMutation(
      {
        repoPath: repoPath ?? '',
        repoId: item.repoId,
        sourceContext,
        type: 'pr',
        number: item.number
      },
      { local: false }
    )
  }
}
