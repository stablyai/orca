import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { REVIEW_START_POINT_REPLY_TIMEOUT_MS } from '#shared/worktree/creation/worktree-create-timeout'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { GitLabMrStartPoint } from '../../../../../shared/worktree/types'
import { reviewStartPointErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export async function resolveGitLabMrStartPointForRepo({
  repoId,
  target,
  mr
}: {
  repoId: string
  /** The repo owner's transport; `null` (no routable owner) is refused. */
  target: RuntimeClientTarget | null
  mr: Pick<GitLabWorkItem, 'number'> &
    Partial<Pick<GitLabWorkItem, 'branchName' | 'baseRefName' | 'isCrossRepository'>>
}): Promise<GitLabMrStartPoint> {
  if (!target) {
    throw new Error('The project host is unresolved. Refresh the project and retry.')
  }
  // Creating from an MR is a user act: it may start the repo's stopped WSL distro.
  const mrFields = {
    wakeWslDistro: true,
    mrIid: mr.number,
    ...(mr.branchName ? { sourceBranch: mr.branchName } : {}),
    ...(mr.baseRefName ? { targetBranch: mr.baseRefName } : {}),
    ...(mr.isCrossRepository !== undefined ? { isCrossRepository: mr.isCrossRepository } : {})
  }
  const result =
    target.kind === 'local'
      ? await window.api.worktrees.resolveMrBase({ repoId, ...mrFields })
      : await callRuntimeRpc(
          target,
          'worktree.resolveMrBase',
          { repo: repoId, ...mrFields },
          { timeoutMs: 30_000, responseTimeoutMs: REVIEW_START_POINT_REPLY_TIMEOUT_MS }
        )
  if ('error' in result) {
    throw new Error(reviewStartPointErrorText(result))
  }
  return result
}
