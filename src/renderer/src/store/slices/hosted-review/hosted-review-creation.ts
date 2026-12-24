import type { AppState } from '../../types'
import type { HostedReviewSlice } from './hosted-review'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult
} from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hostedReviewBaseNeedsExactRefSupport } from '../../../../../shared/source-control/hosted-review/hosted-review-refs'
import { hostedReviewCreateReplyBudget } from '../../../../../shared/source-control/hosted-review/hosted-review-create-timeout'
import {
  HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_EXACT_BASE_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import {
  findHostedReviewRepoByPath,
  hostedReviewRepoOwnerTarget
} from './hosted-review-cache-state'

async function callHostedReviewCreation<T>(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  method: 'hostedReview.create' | 'hostedReview.createStacked',
  params: CreateHostedReviewInput & { repo: string; worktree?: string },
  timeoutMs: number
): Promise<T | Extract<CreateHostedReviewResult, { ok: false }>> {
  const proof = hostedReviewBaseNeedsExactRefSupport(params.base)
    ? await runtimeEnvironmentCapabilityProof(
        target.environmentId,
        HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY
      )
    : undefined
  if (proof && !proof.supported) {
    return {
      ok: false,
      code: 'validation',
      error: HOSTED_REVIEW_EXACT_BASE_UPDATE_REQUIRED_MESSAGE
    }
  }
  return callRuntimeRpc<T>(target, method, params, {
    timeoutMs,
    ...hostedReviewCreateReplyBudget(params.provider),
    expectedEnvironmentPairingRevision: proof?.pairingRevision,
    expectedEnvironmentRuntimeId: proof?.runtimeId
  })
}

export function createHostedReviewCreation(
  get: () => AppState
): Pick<HostedReviewSlice, 'createHostedReview' | 'createStackedHostedReview'> {
  return {
    createHostedReview: async (repoPath, input) => {
      const repo = findHostedReviewRepoByPath(
        get().repos,
        repoPath,
        input.repoId,
        input.repoOwnerExecutionHostId
      )
      const target = hostedReviewRepoOwnerTarget(repo)
      const {
        repoId: inputRepoId,
        repoOwnerExecutionHostId: _ownerHostId,
        ...hostedReviewInput
      } = input
      if (target.kind === 'environment') {
        const { worktreePath, ...runtimeInput } = hostedReviewInput
        return callHostedReviewCreation<CreateHostedReviewResult>(
          target,
          'hostedReview.create',
          {
            repo: repo?.id ?? repoPath,
            ...(worktreePath ? { worktree: `path:${worktreePath}` } : {}),
            ...runtimeInput
          },
          60_000
        )
      }
      return window.api.hostedReview.create({
        repoPath,
        repoId: repo?.id ?? inputRepoId ?? undefined,
        connectionId: repo?.connectionId ?? null,
        ...hostedReviewInput
      })
    },

    createStackedHostedReview: async (repoPath, input) => {
      const repo = findHostedReviewRepoByPath(
        get().repos,
        repoPath,
        input.repoId,
        input.repoOwnerExecutionHostId
      )
      const target = hostedReviewRepoOwnerTarget(repo)
      const {
        repoId: inputRepoId,
        repoOwnerExecutionHostId: _ownerHostId,
        ...hostedReviewInput
      } = input
      if (target.kind === 'environment') {
        const { worktreePath, ...runtimeInput } = hostedReviewInput
        return callHostedReviewCreation<CreateStackedHostedReviewResult>(
          target,
          'hostedReview.createStacked',
          {
            repo: repo?.id ?? repoPath,
            ...(worktreePath ? { worktree: `path:${worktreePath}` } : {}),
            ...runtimeInput
          },
          90_000
        )
      }
      return window.api.hostedReview.createStacked({
        repoPath,
        repoId: repo?.id ?? inputRepoId ?? undefined,
        connectionId: repo?.connectionId ?? null,
        ...hostedReviewInput
      })
    }
  }
}
