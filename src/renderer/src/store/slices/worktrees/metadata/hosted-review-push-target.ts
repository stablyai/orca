import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { REVIEW_START_POINT_REPLY_TIMEOUT_MS } from '#shared/worktree/creation/worktree-create-timeout'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isPositiveHostedReviewNumber } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { GitPushTarget, Worktree } from '../../../../../../shared/worktree/types'

export const hostedReviewPushTargetLookupsInFlight = new Set<string>()

export async function resolveGitHubReviewPushTarget(
  target: RuntimeClientTarget,
  repoId: string,
  prNumber: number
): Promise<GitPushTarget | undefined> {
  try {
    const result =
      target.kind === 'local'
        ? await window.api.worktrees.resolvePrBase({ repoId, prNumber })
        : await callRuntimeRpc(
            target,
            'worktree.resolvePrBase',
            { repo: repoId, prNumber },
            { timeoutMs: 30_000, responseTimeoutMs: REVIEW_START_POINT_REPLY_TIMEOUT_MS }
          )
    if ('error' in result) {
      console.warn(`Failed to resolve push target for PR #${prNumber}: ${result.error}`)
      return undefined
    }
    return result.pushTarget
  } catch (error) {
    console.warn(
      `Failed to resolve push target for PR #${prNumber}:`,
      error instanceof Error ? error.message : error
    )
    return undefined
  }
}

export async function resolveGitLabReviewPushTarget(
  target: RuntimeClientTarget,
  repoId: string,
  mrIid: number
): Promise<GitPushTarget | undefined> {
  try {
    const result =
      target.kind === 'local'
        ? await window.api.worktrees.resolveMrBase({ repoId, mrIid })
        : await callRuntimeRpc(
            target,
            'worktree.resolveMrBase',
            { repo: repoId, mrIid },
            { timeoutMs: 30_000, responseTimeoutMs: REVIEW_START_POINT_REPLY_TIMEOUT_MS }
          )
    if ('error' in result) {
      console.warn(`Failed to resolve push target for MR !${mrIid}: ${result.error}`)
      return undefined
    }
    return result.pushTarget
  } catch (error) {
    console.warn(
      `Failed to resolve push target for MR !${mrIid}:`,
      error instanceof Error ? error.message : error
    )
    return undefined
  }
}

export function getHostedReviewPushTargetLookup(worktree: Worktree): {
  key: string
  resolve: (target: RuntimeClientTarget) => Promise<GitPushTarget | undefined>
} | null {
  const hostScope = worktree.hostId ?? ''
  if (isPositiveHostedReviewNumber(worktree.linkedPR)) {
    const prNumber = worktree.linkedPR
    return {
      key: `${worktree.id}:${hostScope}:github:${prNumber}`,
      resolve: (target) => resolveGitHubReviewPushTarget(target, worktree.repoId, prNumber)
    }
  }
  if (isPositiveHostedReviewNumber(worktree.linkedGitLabMR)) {
    const mrIid = worktree.linkedGitLabMR
    return {
      key: `${worktree.id}:${hostScope}:gitlab:${mrIid}`,
      resolve: (target) => resolveGitLabReviewPushTarget(target, worktree.repoId, mrIid)
    }
  }
  return null
}
