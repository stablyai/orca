import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  probeFireworksNexus,
  type FireworksNexusProbeOptions
} from '../../../fireworks-nexus/nexus-status-probe'

// Nexus reports a 5-hour rolling session window and a monthly plan window.
const SESSION_WINDOW_MINUTES = 300
const MONTHLY_WINDOW_MINUTES = 43_200

function failure(
  status: 'error' | 'unavailable',
  failureKind: UsageRateLimitFailureKind,
  error: string,
  updatedAt: number
): ProviderRateLimits {
  return {
    provider: 'fireworks-nexus',
    session: null,
    weekly: null,
    updatedAt,
    error,
    status,
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

function planWindow(usedPercent: number, windowMinutes: number): RateLimitWindow {
  return {
    usedPercent: Math.min(100, Math.max(0, usedPercent)),
    windowMinutes,
    resetsAt: null,
    resetDescription: null
  }
}

/** Read Fireworks Nexus plan usage from the `nexus` CLI and its sanitized credit-standing cache. */
export async function fetchFireworksNexusUsage(
  options: FireworksNexusProbeOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  const probe = await probeFireworksNexus(options)
  if (options.signal?.aborted) {
    return failure(
      'error',
      'usage-unavailable',
      'Fireworks Nexus usage refresh was cancelled.',
      now()
    )
  }
  if (probe.failure) {
    return failure(probe.failure.status, probe.failure.kind, probe.failure.message, now())
  }
  const usage = probe.planUsage
  if (usage.kind === 'none') {
    return failure(
      'unavailable',
      'no-subscription',
      'Fireworks Nexus has no plan usage for this account.',
      now()
    )
  }
  if (usage.kind === 'missing') {
    return failure(
      'unavailable',
      'usage-unavailable',
      'Fireworks Nexus plan usage is not available yet. Run `nexus status` to refresh it.',
      now()
    )
  }
  const session =
    usage.sessionUsedPercent === null
      ? null
      : planWindow(usage.sessionUsedPercent, SESSION_WINDOW_MINUTES)
  const monthly =
    usage.monthlyUsedPercent === null
      ? null
      : planWindow(usage.monthlyUsedPercent, MONTHLY_WINDOW_MINUTES)
  if (!session && !monthly) {
    return failure(
      'unavailable',
      'no-subscription',
      'Fireworks Nexus has no plan usage for this account.',
      now()
    )
  }
  return {
    provider: 'fireworks-nexus',
    session,
    weekly: null,
    monthly,
    // Nexus's cache timestamp is the real freshness of the percentages, not when we read them.
    updatedAt: usage.fetchedAt,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], credentialSource: 'nexus-cli' }
  }
}
