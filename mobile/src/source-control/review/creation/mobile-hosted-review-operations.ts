import { BITBUCKET_DRAFT_CREATION_REPLY_TIMEOUT_MS } from '../../../../../src/shared/source-control/hosted-review/bitbucket-draft-creation-budget'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcSendParams } from '../../../../../src/shared/rpc-contract/rpc-send-params'
import { hostedReviewBaseNeedsExactRefSupport } from '../../../../../src/shared/source-control/hosted-review/hosted-review-refs'
import {
  BITBUCKET_DRAFT_CREATION_RUNTIME_CAPABILITY,
  BITBUCKET_DRAFT_CREATION_UPDATE_REQUIRED_MESSAGE,
  HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_EXACT_BASE_UPDATE_REQUIRED_MESSAGE
} from '../../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'
import {
  captureGitHubInvocation,
  supportsExactGitHubOperations
} from '../github-operations/github-target-invocation'
import {
  rpcResultVariant,
  rpcResultVariants
} from '../../../transport/rpc/rpc-operation-result-reader'
import {
  hostedReviewCreateFailedSchema,
  hostedReviewCreateOkSchema,
  hostedReviewEligibilitySchema,
  type MobileHostedReviewCreateFailed,
  type MobileHostedReviewCreateOk
} from './hosted-review-reply-schema'

export type MobileHostedReviewCreateReply =
  | MobileHostedReviewCreateOk
  | MobileHostedReviewCreateFailed

// Eligibility is advisory; skip refusal and let mobile fail closed.
export const hostedReviewEligibilityRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'hostedReview.creation-eligibility-or-skip',
    method: 'hostedReview.getCreationEligibility',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('creation-eligibility', hostedReviewEligibilitySchema)
  })
)

// Accepted creation may fail in-band; put success first so a stray error cannot override ok: true.
export const hostedReviewCreateRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'hostedReview.create',
    method: 'hostedReview.create',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariants<'create-succeeded' | 'create-refused', MobileHostedReviewCreateReply>([
      rpcResultVariant('create-succeeded', hostedReviewCreateOkSchema),
      rpcResultVariant('create-refused', hostedReviewCreateFailedSchema)
    ])
  })
)

export async function sendMobileHostedReviewCreate(
  sender: UnvalidatedRpcRequestPort,
  params: RpcSendParams<'hostedReview.create'>
): ReturnType<typeof hostedReviewCreateRun.request> {
  const needsDraftSupport = params.provider === 'bitbucket' && params.draft === true
  const needsExactBaseSupport = hostedReviewBaseNeedsExactRefSupport(params.base)
  const updateMessage = needsDraftSupport
    ? BITBUCKET_DRAFT_CREATION_UPDATE_REQUIRED_MESSAGE
    : HOSTED_REVIEW_EXACT_BASE_UPDATE_REQUIRED_MESSAGE
  if (!needsExactBaseSupport && !needsDraftSupport) {
    return hostedReviewCreateRun.request(sender, params)
  }
  if (!isRpcClient(sender)) {
    throw new Error(updateMessage)
  }

  const route = () => sender.requestRoute?.(params) ?? { client: sender }
  const { client, intermediary } = route()
  const sameRoute = () => {
    const current = route()
    return current.client === client && current.intermediary === intermediary
  }
  const invocation = captureGitHubInvocation(client, sameRoute)
  const relay = intermediary && captureGitHubInvocation(intermediary, sameRoute)
  const beforeSend = () => {
    invocation.assertCurrent()
    relay?.assertCurrent()
  }
  const options = { timeoutMs: 15_000, failWhenDisconnected: true, beforeSend }
  try {
    const [status, relayStatus] = await Promise.all([
      invocation.status(options),
      relay?.status(options)
    ])
    const sourceId = status.hostDescriptor?.installationId
    if (
      (needsExactBaseSupport &&
        !status.capabilities?.includes(HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY)) ||
      (needsDraftSupport &&
        !status.capabilities?.includes(BITBUCKET_DRAFT_CREATION_RUNTIME_CAPABILITY)) ||
      !status.runtimeId ||
      !sourceId ||
      (relay &&
        (!relayStatus ||
          !supportsExactGitHubOperations(relayStatus) ||
          client.carriesRpcEnvelope?.() === false))
    ) {
      throw new Error(updateMessage)
    }
    const request = { ...params, ...(needsDraftSupport ? { bitbucketDraftOptIn: true } : {}) }
    return await hostedReviewCreateRun.request(client, request, {
      ...options,
      timeoutMs: 60_000,
      ...(needsDraftSupport
        ? { responseTimeoutMs: BITBUCKET_DRAFT_CREATION_REPLY_TIMEOUT_MS }
        : {}),
      envelope: { expectedRuntimeSource: { sourceId, runtimeId: status.runtimeId } }
    })
  } finally {
    invocation.retire()
    relay?.retire()
  }
}

function isRpcClient(sender: UnvalidatedRpcRequestPort): sender is RpcClient {
  return 'getState' in sender && 'onStateChange' in sender
}
