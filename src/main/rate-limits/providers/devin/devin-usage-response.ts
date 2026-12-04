import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { WEEKLY_WINDOW_MINUTES } from '../../../../shared/agent-usage/display/usage-provider-windows'

const responseSchema = lazyZodSchema(() => {
  const percent = z.number().min(0).max(100).nullish()
  // Protobuf JSON sends int64 reset timestamps as decimal strings.
  const seconds = z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(0).max(8_640_000_000_000))
    .nullish()
  const plan = z
    .object({
      planName: z.string().optional(),
      hideDailyQuota: z.boolean().optional(),
      hideWeeklyQuota: z.boolean().optional()
    })
    .nullish()
  return z.object({
    planInfo: plan,
    userStatus: z.object({
      planStatus: z
        .object({
          planInfo: plan,
          dailyQuotaRemainingPercent: percent,
          weeklyQuotaRemainingPercent: percent,
          dailyQuotaResetAtUnix: seconds,
          weeklyQuotaResetAtUnix: seconds
        })
        .nullish()
    })
  })
})

function window(
  minutes: number,
  remaining: number | null | undefined,
  reset: number | null | undefined
): RateLimitWindow | null {
  // A dated window without a percentage is protobuf's omitted zero, not an absent window.
  return remaining == null && !reset
    ? null
    : {
        windowMinutes: minutes,
        usedPercent: 100 - (remaining ?? 0),
        resetsAt: reset ? reset * 1000 : null,
        resetDescription: null
      }
}

export function parseDevinUsageResponse(payload: unknown) {
  const parsed = responseSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const { planInfo, userStatus } = parsed.data
  const quota = userStatus.planStatus
  const nested = quota?.planInfo
  return {
    planType: planInfo?.planName || nested?.planName || null,
    session:
      (planInfo?.hideDailyQuota ?? nested?.hideDailyQuota)
        ? null
        : window(1440, quota?.dailyQuotaRemainingPercent, quota?.dailyQuotaResetAtUnix),
    weekly:
      (planInfo?.hideWeeklyQuota ?? nested?.hideWeeklyQuota)
        ? null
        : window(
            WEEKLY_WINDOW_MINUTES,
            quota?.weeklyQuotaRemainingPercent,
            quota?.weeklyQuotaResetAtUnix
          )
  }
}
