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

export function antigravityAutoReviewReason(params: unknown): string {
  const review = autoReviewSchema.safeParse(params).data?._meta.antigravity.autoReview
  if (!review) {
    return 'Antigravity did not report an automatic review result or escalation reason.'
  }
  return [
    `Antigravity automatic review: ${review.decision} (${review.mode}).`,
    review.trigger
      ? `${review.trigger.type}${review.trigger.detail ? `: ${review.trigger.detail}` : ''}`
      : undefined
  ]
    .filter(Boolean)
    .join('\n')
}
