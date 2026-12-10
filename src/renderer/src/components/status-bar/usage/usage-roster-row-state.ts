import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getOwnerNotSetUpLabel,
  getOwnerNotSetUpNote
} from '../../../../../shared/agent-usage/status-copy/owner-not-set-up-copy'
import { getProviderUsageStatusLabel } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'

export type UsageRosterRowState = {
  kind: 'usage' | 'loading' | 'sign-in' | 'unavailable' | 'error' | 'empty'
  statusLabel: string | null
  /** A second line under the row, for context the label cannot fit. */
  detail?: string | null
  /** Longer explanation shown behind an info icon after the status label. */
  note?: string | null
}

const CONFIRMED_SIGN_OUT_PATTERNS = [
  /\bnot signed in\b/i,
  /\bnot logged in\b/i,
  /\blogged out\b/i,
  /\bauthentication required\b/i,
  /\b(?:sign|log)[ -]?in required\b/i,
  /\bplease (?:sign|log) in\b/i,
  /\bplease reauthenticate\b/i
]

export function isConfirmedSignedOut(provider: ProviderRateLimits): boolean {
  if (provider.usageMetadata?.failureKind === 'missing-credentials') {
    return true
  }
  // Auth wording may describe a refresh/network failure; only proven sign-out warrants a sign-in CTA.
  if (provider.usageMetadata?.failureKind) {
    return false
  }
  const error = provider.error
  return Boolean(error && CONFIRMED_SIGN_OUT_PATTERNS.some((pattern) => pattern.test(error)))
}

export function getUsageRosterRowState(
  provider: ProviderRateLimits,
  hasUsage: boolean,
  t: Translate = translate
): UsageRosterRowState {
  if (hasUsage) {
    return { kind: 'usage', statusLabel: null }
  }
  const placeholder = provider.usageMetadata?.ownerNotSetUp
  if (placeholder) {
    const note = getOwnerNotSetUpNote(placeholder, t)
    return {
      kind: 'unavailable',
      statusLabel: getOwnerNotSetUpLabel(placeholder, t),
      ...(placeholder.kind === 'claude-unknown' ? { note } : { detail: note })
    }
  }
  if (provider.status === 'idle' || provider.status === 'fetching') {
    return {
      kind: 'loading',
      statusLabel: t('auto.components.status.bar.UsageRosterPanel.loadingUsage', 'Loading usage…')
    }
  }
  if (provider.provider === 'codebuddy' && provider.status === 'unavailable') {
    return {
      kind: 'unavailable',
      statusLabel: t(
        'auto.components.status.bar.UsageRosterPanel.usageUnavailable',
        'Usage unavailable'
      ),
      detail: t(
        'usage.codeBuddyCn.unavailable',
        'Requires a readable Windows personal CodeBuddy CN login without auth overrides. Confirm the same account is signed in on the CodeBuddy website.'
      )
    }
  }
  if (isConfirmedSignedOut(provider)) {
    return {
      kind: 'sign-in',
      statusLabel: t('auto.components.status.bar.UsageRosterPanel.notSignedIn', 'not signed in')
    }
  }
  if (provider.status === 'error') {
    return { kind: 'error', statusLabel: getProviderUsageStatusLabel(provider, t) }
  }
  if (provider.status === 'unavailable') {
    return {
      kind: 'unavailable',
      statusLabel: t(
        'auto.components.status.bar.UsageRosterPanel.usageUnavailable',
        'Usage unavailable'
      )
    }
  }
  return {
    kind: 'empty',
    statusLabel: t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')
  }
}
