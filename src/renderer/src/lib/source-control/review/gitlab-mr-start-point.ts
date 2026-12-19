import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GitLabProjectRef } from '../../../../../shared/gitlab/gitlab-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitLabMrStartPoint } from '../../../../../shared/worktree/types'
import type { ReviewStartPointFailure } from '../../../../../shared/worktree/hosted-review/review-start-point-failure-copy'
import { reviewStartPointErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export type GitLabMrStartPointInput = {
  repoId: string
  mrIid: number
  /** The repo owner's transport; `null` (no routable owner) is refused. */
  target: RuntimeClientTarget | null
  sourceBranch?: string
  targetBranch?: string
  isCrossRepository?: boolean
  expectedProjectRef?: GitLabProjectRef
}

export async function resolveGitLabMrStartPointForRepo({
  repoId,
  mrIid,
  target,
  sourceBranch,
  targetBranch,
  isCrossRepository,
  expectedProjectRef
}: GitLabMrStartPointInput): Promise<GitLabMrStartPoint> {
  if (!target) {
    throw new Error('The project host is unresolved. Refresh the project and retry.')
  }
  // Creating or launching from an MR is a user act: it may start the repo's stopped WSL distro.
  const mrFields = {
    wakeWslDistro: true,
    mrIid,
    ...(sourceBranch ? { sourceBranch } : {}),
    ...(targetBranch ? { targetBranch } : {}),
    ...(isCrossRepository !== undefined ? { isCrossRepository } : {}),
    ...(expectedProjectRef ? { expectedProjectRef } : {})
  }
  const result =
    target.kind === 'local'
      ? await window.api.worktrees.resolveMrBase({ repoId, ...mrFields })
      : await callRuntimeRpc<GitLabMrStartPoint | ReviewStartPointFailure>(
          target,
          'worktree.resolveMrBase',
          { repo: repoId, ...mrFields },
          { timeoutMs: 30_000 }
        )
  if ('error' in result) {
    throw new Error(reviewStartPointErrorText(result))
  }
  // Older hosts omit branchNameOverride; recover it from pushTarget or the known MR source branch.
  const branchNameOverride =
    result.branchNameOverride?.trim() ||
    result.pushTarget?.branchName?.trim() ||
    sourceBranch?.trim() ||
    undefined
  return {
    ...result,
    ...(branchNameOverride ? { branchNameOverride } : {})
  }
}
