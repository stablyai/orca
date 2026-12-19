import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { GitLabProjectRef } from '../../../../../shared/gitlab/gitlab-types'
import { WORKTREE_RESOLVE_MR_BASE_PROJECT_VERIFY_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitLabMrStartPoint } from '../../../../../shared/worktree/types'
import {
  reviewStartPointFailure,
  type ReviewStartPointFailure
} from '../../../../../shared/worktree/hosted-review/review-start-point-failure-copy'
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
  requireProjectRefVerification?: boolean
}

export async function resolveGitLabMrStartPointForRepo({
  repoId,
  mrIid,
  target,
  sourceBranch,
  targetBranch,
  isCrossRepository,
  expectedProjectRef,
  requireProjectRefVerification
}: GitLabMrStartPointInput): Promise<GitLabMrStartPoint> {
  if (!target) {
    throw new Error('The project host is unresolved. Refresh the project and retry.')
  }
  let expectedEnvironmentPairingRevision: number | undefined
  let expectedEnvironmentRuntimeId: string | undefined
  if (requireProjectRefVerification) {
    if (!expectedProjectRef) {
      throw new Error(
        reviewStartPointErrorText(reviewStartPointFailure('gitlab.projectVerificationUnsupported'))
      )
    }
    if (target.kind === 'environment') {
      const proof = await runtimeEnvironmentCapabilityProof(
        target.environmentId,
        WORKTREE_RESOLVE_MR_BASE_PROJECT_VERIFY_RUNTIME_CAPABILITY,
        15_000
      )
      if (!proof.supported) {
        throw new Error(
          reviewStartPointErrorText(
            reviewStartPointFailure('gitlab.projectVerificationUnsupported')
          )
        )
      }
      expectedEnvironmentPairingRevision = proof.pairingRevision
      expectedEnvironmentRuntimeId = proof.runtimeId
    }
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
          {
            timeoutMs: 30_000,
            ...(expectedEnvironmentPairingRevision !== undefined
              ? { expectedEnvironmentPairingRevision }
              : {}),
            ...(expectedEnvironmentRuntimeId ? { expectedEnvironmentRuntimeId } : {})
          }
        )
  if ('error' in result) {
    throw new Error(reviewStartPointErrorText(result))
  }
  // Older hosts omit branchNameOverride; recover only from pushTarget so a legacy host
  // without pushTarget never implicitly adopts an idle branch with unrelated push config.
  const branchNameOverride =
    result.branchNameOverride?.trim() || result.pushTarget?.branchName?.trim() || undefined
  return {
    ...result,
    ...(branchNameOverride ? { branchNameOverride } : {})
  }
}
