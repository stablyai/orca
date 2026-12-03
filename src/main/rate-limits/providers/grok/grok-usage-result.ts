import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { identifyQuotaReading } from '../../rate-limit-reading-identity'
import { grokQuotaIdentity, type GrokAuthSession } from './grok-auth'

export function billingUsageResult(
  windows: { weekly?: RateLimitWindow | null; monthly?: RateLimitWindow | null },
  subscriptionTier: string | undefined,
  session: GrokAuthSession
): ProviderRateLimits {
  const tier = subscriptionTier?.trim()
  const authLabel = session.email?.trim() || session.userId || 'Grok account'
  const provenance = tier ? `${authLabel} (${tier})` : authLabel
  return identifyQuotaReading(
    {
      provider: 'grok',
      session: null,
      weekly: windows.weekly ?? null,
      ...(windows.monthly ? { monthly: windows.monthly } : {}),
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'oauth',
        authProvenance: provenance
      }
    },
    grokQuotaIdentity(session)
  )
}
