import { BITBUCKET_DRAFT_CREATION_REPLY_TIMEOUT_MS } from '../../../../../shared/source-control/hosted-review/bitbucket-draft-creation-budget'
import type { AppState } from '../../types'
import type { HostedReviewSlice } from './hosted-review'
import { translate } from '@/i18n/i18n'
import { rejectUnconfirmedBitbucketDraftResult } from '../../../../../shared/source-control/hosted-review/bitbucket-draft-creation-safety'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult
} from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hostedReviewBaseNeedsExactRefSupport } from '../../../../../shared/source-control/hosted-review/hosted-review-refs'
import {
  BITBUCKET_DRAFT_CREATION_RUNTIME_CAPABILITY,
  BITBUCKET_DRAFT_CREATION_UPDATE_REQUIRED_MESSAGE,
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
  const needsDraftSupport = params.provider === 'bitbucket' && params.draft === true
  const draftProof = needsDraftSupport
    ? await runtimeEnvironmentCapabilityProof(
        target.environmentId,
        BITBUCKET_DRAFT_CREATION_RUNTIME_CAPABILITY
      )
    : undefined
  if (draftProof && !draftProof.supported) {
    return {
      ok: false,
      code: 'validation',
      error: BITBUCKET_DRAFT_CREATION_UPDATE_REQUIRED_MESSAGE
    }
  }
  const baseProof = hostedReviewBaseNeedsExactRefSupport(params.base)
    ? await runtimeEnvironmentCapabilityProof(
        target.environmentId,
        HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY
      )
    : undefined
  if (baseProof && !baseProof.supported) {
    return {
      ok: false,
      code: 'validation',
      error: HOSTED_REVIEW_EXACT_BASE_UPDATE_REQUIRED_MESSAGE
    }
  }
  if (
    draftProof &&
    baseProof &&
    (draftProof.runtimeId !== baseProof.runtimeId ||
      draftProof.pairingRevision !== baseProof.pairingRevision)
  ) {
    return {
      ok: false,
      code: 'validation',
      error: BITBUCKET_DRAFT_CREATION_UPDATE_REQUIRED_MESSAGE
    }
  }
  const proof = draftProof ?? baseProof
  return callRuntimeRpc<T>(
    target,
    method,
    {
      ...params,
      ...(needsDraftSupport ? { bitbucketDraftOptIn: true } : {})
    },
    {
      timeoutMs,
      ...(needsDraftSupport
        ? { responseTimeoutMs: BITBUCKET_DRAFT_CREATION_REPLY_TIMEOUT_MS }
        : {}),
      expectedEnvironmentPairingRevision: proof?.pairingRevision,
      expectedEnvironmentRuntimeId: proof?.runtimeId
    }
  )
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
        const result = await callHostedReviewCreation<CreateHostedReviewResult>(
          target,
          'hostedReview.create',
          {
            repo: repo?.id ?? repoPath,
            ...(worktreePath ? { worktree: `path:${worktreePath}` } : {}),
            ...runtimeInput
          },
          60_000
        )
        return rejectUnconfirmedBitbucketDraftResult(input, result, translate)
      }
      const result = await window.api.hostedReview.create({
        repoPath,
        repoId: repo?.id ?? inputRepoId ?? undefined,
        connectionId: repo?.connectionId ?? null,
        ...hostedReviewInput
      })
      return rejectUnconfirmedBitbucketDraftResult(input, result, translate)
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
