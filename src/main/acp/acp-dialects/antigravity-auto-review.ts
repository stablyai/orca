import {
  APPROVAL_AUTO_REVIEW_LIMITS,
  approvalAutoReviewText,
  type ApprovalAutoReview
} from '../../../shared/agent-session/requests/prompts/approval-auto-review'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const autoReviewSchema = lazyZodSchema(() =>
  z.object({
    _meta: z.object({
      antigravity: z.object({
        autoReview: z.object({
          decision: z.string().max(APPROVAL_AUTO_REVIEW_LIMITS.decision).trim().min(1),
          mode: z.string().max(APPROVAL_AUTO_REVIEW_LIMITS.mode).trim().min(1),
          trigger: z
            .object({
              type: z.string().max(APPROVAL_AUTO_REVIEW_LIMITS.triggerType).trim().min(1),
              detail: z.string().max(APPROVAL_AUTO_REVIEW_LIMITS.triggerDetail).optional()
            })
            .optional()
        })
      })
    })
  })
)

const hasAutoReviewFieldSchema = lazyZodSchema(() =>
  z.object({
    _meta: z.object({
      antigravity: z
        .record(z.string(), z.unknown())
        .refine((value) => Object.hasOwn(value, 'autoReview'))
    })
  })
)

export function antigravityAutoReview(
  params: unknown,
  context?: { expectsAutoReview?: boolean }
): { automaticReview: ApprovalAutoReview; decisionReason: string } | undefined {
  const result = autoReviewSchema.safeParse(params).data?._meta.antigravity.autoReview ?? null
  if (
    result === null &&
    !context?.expectsAutoReview &&
    !hasAutoReviewFieldSchema.safeParse(params).success
  ) {
    return undefined
  }
  const automaticReview: ApprovalAutoReview = { provider: 'antigravity', result }
  return { automaticReview, decisionReason: approvalAutoReviewText(automaticReview) }
}
