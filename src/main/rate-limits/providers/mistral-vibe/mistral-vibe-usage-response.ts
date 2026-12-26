import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

const accountSchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(['ready', 'missing_key', 'unauthorized', 'unavailable']),
    plan: z.object({ kind: z.string(), name: z.string(), title: z.string().nullish() }).nullish(),
    budget: z
      .object({
        usagePercentage: z.number().finite().nonnegative(),
        resetAt: z.string().nullish(),
        paygEnabled: z.boolean().optional()
      })
      .nullish()
  })
)

export function mistralVibeUsageUnavailable(
  error: string,
  failureKind: NonNullable<ProviderRateLimits['usageMetadata']>['failureKind'] = 'usage-unavailable'
): ProviderRateLimits {
  return {
    provider: 'mistral-vibe',
    session: null,
    weekly: null,
    monthly: null,
    status: 'unavailable',
    updatedAt: Date.now(),
    error,
    usageMetadata: { source: 'cli', failureKind }
  }
}

export function parseMistralVibeUsage(value: unknown): ProviderRateLimits {
  const parsed = z.object({ account: accountSchema }).safeParse(value)
  if (!parsed.success) {
    return {
      ...mistralVibeUsageUnavailable(
        'Mistral Vibe returned an unreadable usage response.',
        'parse'
      ),
      status: 'error'
    }
  }
  const account = parsed.data.account
  if (account.status === 'missing_key' || account.status === 'unauthorized') {
    return mistralVibeUsageUnavailable(
      'Sign in to Mistral Vibe in AI provider accounts.',
      'missing-credentials'
    )
  }
  const planType = account.plan?.title ?? account.plan?.name ?? null
  if (!account.budget || account.status !== 'ready') {
    return {
      ...mistralVibeUsageUnavailable(
        account.plan?.kind === 'api'
          ? 'This Mistral account uses API billing. Vibe does not report a subscription allowance.'
          : 'Mistral Vibe has not reported an allowance for this account.'
      ),
      usageMetadata: { source: 'cli', failureKind: 'usage-unavailable', unsupportedUsage: true },
      planType
    }
  }
  const reset = account.budget.resetAt ? Date.parse(account.budget.resetAt) : Number.NaN
  return {
    provider: 'mistral-vibe',
    session: null,
    weekly: null,
    monthly: {
      usedPercent: Math.min(100, account.budget.usagePercentage),
      windowMinutes: 43_200,
      resetsAt: Number.isFinite(reset) ? reset : null,
      resetDescription: null
    },
    planType,
    status: 'ok',
    updatedAt: Date.now(),
    error: null,
    usageMetadata: { source: 'cli' }
  }
}
