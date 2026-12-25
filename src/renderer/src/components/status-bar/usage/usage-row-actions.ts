import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getClaudeResetOffers } from '../../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import type { ExplicitUsageRefreshProvider } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { withoutResetWindows } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { getUsageWindowSections } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  isCodexUsageWaitingForCodex,
  isUsageRateLimitError
} from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { validResetAt } from './usage-reset-caption'
import { isConfirmedSignedOut } from './usage-roster-row-state'

type ProviderId = ProviderRateLimits['provider']

const REFRESHABLE_PROVIDERS: ReadonlySet<ProviderId> = new Set([
  'claude',
  'codex',
  'antigravity',
  'copilot',
  'cursor',
  'kimi',
  'opencode-go',
  'zcode',
  'deepseek',
  'grok'
])

const NON_RETRYABLE_CLAUDE_FAILURES: ReadonlySet<string> = new Set([
  'deferred-by-live-session',
  'stale-token',
  'refreshable-credentials-without-token',
  'delegated-refresh-required',
  'keychain-unavailable',
  'cli-unavailable',
  'usage-unavailable',
  'missing-scope',
  'missing-credentials'
])

export function canRefreshProviderUsage(
  provider: ProviderId
): provider is ExplicitUsageRefreshProvider {
  return REFRESHABLE_PROVIDERS.has(provider)
}

export function hasExhaustedUsageWindow(p: ProviderRateLimits): boolean {
  return getUsageWindowSections(p).some(
    (section) => section.window !== null && Math.round(section.window.usedPercent) >= 100
  )
}

function isRetryableUsageError(p: ProviderRateLimits, now: number): boolean {
  if (
    (p.status !== 'error' && !(p.status === 'fetching' && Boolean(p.error))) ||
    isConfirmedSignedOut(p)
  ) {
    return false
  }
  const kind = p.usageMetadata?.failureKind
  if (
    ((p.provider === 'grok' || p.provider === 'kimi') && kind === 'delegated-refresh-required') ||
    kind === 'network'
  ) {
    return true
  }
  if (isUsageRateLimitError(p)) {
    const retryAtMs = p.usageMetadata?.retryAtMs
    return typeof retryAtMs === 'number' && Number.isFinite(retryAtMs) && retryAtMs <= now
  }
  if (
    (p.provider === 'claude' && kind && NON_RETRYABLE_CLAUDE_FAILURES.has(kind)) ||
    ((p.provider === 'cursor' || p.provider === 'deepseek') && kind === 'stale-token') ||
    kind === 'no-subscription'
  ) {
    return false
  }
  return true
}

/** True when a per-agent re-read could change what this row shows (derived, nothing stored). */
export function needsUsageRefresh(p: ProviderRateLimits, now: number): boolean {
  if (
    !canRefreshProviderUsage(p.provider) ||
    p.usageMetadata?.ownerNotSetUp ||
    p.usageMetadata?.unverifiableOwner ||
    isCodexUsageUnavailable(p) ||
    isCodexUsageSignInRequired(p) ||
    isCodexUsageWaitingForCodex(p) ||
    p.status === 'idle' ||
    p.status === 'unavailable' ||
    (p.provider === 'claude' &&
      (p.status === 'error' || (p.status === 'fetching' && Boolean(p.error))) &&
      p.usageMetadata?.failureKind === 'missing-scope')
  ) {
    return false
  }
  const hasStaleWindow = getUsageWindowSections(p).some(({ window }) => {
    if (!window) {
      return false
    }
    const resetsAt = validResetAt(window.resetsAt)
    return (
      window.usedPercent >= 100 || (window.usedPercent > 0 && resetsAt !== null && resetsAt <= now)
    )
  })
  return hasStaleWindow || isRetryableUsageError(p, now)
}

/** True when a row can offer a provider's reset action (derived, nothing stored). With `now`, for
 *  drawing the button, limits whose reset passed don't count. */
export function canOfferReset(
  p: ProviderRateLimits,
  options: { canRedeemReset: boolean; isSelectedAccount?: boolean; now?: number }
): boolean {
  if (options.isSelectedAccount === false || !options.canRedeemReset) {
    return false
  }
  if (p.provider === 'codex') {
    return (
      !(p.status === 'error' && isCodexUsageSignInRequired(p)) &&
      (p.rateLimitResetCredits?.availableCount ?? 0) > 0 &&
      hasExhaustedUsageWindow(options.now === undefined ? p : withoutResetWindows(p, options.now))
    )
  }
  if (p.provider === 'claude') {
    return p.status !== 'unavailable' && getClaudeResetOffers(p, options.now).length > 0
  }
  return false
}
