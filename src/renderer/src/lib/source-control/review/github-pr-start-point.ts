import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { REVIEW_START_POINT_REPLY_TIMEOUT_MS } from '#shared/worktree/creation/worktree-create-timeout'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubPrStartPoint } from '#shared/worktree/types'
import { reviewStartPointErrorText } from '@/lib/source-control/remote/code-host-error-copy'

type GitHubPrStartPointInput = {
  repoId: string
  prNumber: number
  /** The repo owner's transport; `null` (no routable owner) is refused. */
  target: RuntimeClientTarget | null
  headRefName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  state?: GitHubWorkItem['state']
  headSha?: string
}

export async function resolveGitHubPrStartPointForRepo({
  repoId,
  prNumber,
  target,
  headRefName,
  baseRefName,
  isCrossRepository,
  state,
  headSha
}: GitHubPrStartPointInput): Promise<GitHubPrStartPoint> {
  if (!target) {
    throw new Error('The project host is unresolved. Refresh the project and retry.')
  }
  // Creating or launching from a PR is a user act: it may start the repo's stopped WSL distro.
  const prFields = {
    wakeWslDistro: true,
    prNumber,
    ...(headRefName ? { headRefName } : {}),
    ...(baseRefName ? { baseRefName } : {}),
    ...(isCrossRepository !== undefined ? { isCrossRepository } : {}),
    ...(state ? { state } : {}),
    ...(headSha ? { headSha } : {})
  }
  const result =
    target.kind === 'local'
      ? await window.api.worktrees.resolvePrBase({ repoId, ...prFields })
      : await callRuntimeRpc(
          target,
          'worktree.resolvePrBase',
          { repo: repoId, ...prFields },
          { timeoutMs: 30_000, responseTimeoutMs: REVIEW_START_POINT_REPLY_TIMEOUT_MS }
        )
  if ('error' in result) {
    throw new Error(reviewStartPointErrorText(result))
  }
  return result
}
