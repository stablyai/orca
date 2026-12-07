import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { AiReviewRunStatusSchema } from '../../../../src/shared/ai-review/ai-review-schema'

const ReviewerSchema = z.object({
  id: z.string(),
  label: z.string(),
  available: z.boolean(),
  unavailableReason: z.string().optional()
})

export const aiReviewReviewersRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'review.reviewers',
    method: 'review.reviewers',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('ai-reviewers', z.object({ reviewers: z.array(ReviewerSchema) }))
  })
)

export const aiReviewStartRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'review.run',
    method: 'review.run',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('ai-review-started', z.object({ run: AiReviewRunStatusSchema }))
  })
)

export const aiReviewCancelRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'review.cancel',
    method: 'review.cancel',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('ai-review-canceled', z.object({ canceled: z.boolean() }))
  })
)

export const aiReviewFindingsRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'review.findings',
    method: 'review.findings',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('ai-review-findings', z.object({ findings: z.array(z.unknown()) }))
  })
)
