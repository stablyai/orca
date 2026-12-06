import {
  approvalAutoReviewText,
  type ApprovalAutoReview
} from '../../../shared/agent-session/requests/prompts/approval-auto-review'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const autoReviewSchema = lazyZodSchema(() =>
  z.object({
    _meta: z.object({
      antigravity: z.object({
        autoReview: z.object({
          decision: z.string().trim().min(1).max(128),
          mode: z.string().trim().min(1).max(128),
          trigger: z
            .object({
              type: z.string().trim().min(1).max(256),
              detail: z.string().max(2048).optional()
            })
            .optional()
        })
      })
    })
  })
)

export function antigravityAutoReview(params: unknown) {
  const result = autoReviewSchema.safeParse(params).data?._meta.antigravity.autoReview ?? null
  const automaticReview: ApprovalAutoReview = { provider: 'antigravity', result }
  return { automaticReview, decisionReason: approvalAutoReviewText(automaticReview) }
}
