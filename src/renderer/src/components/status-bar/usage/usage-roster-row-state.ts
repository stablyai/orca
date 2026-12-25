import { getIntlLocale, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { DshGatewayStatus } from '../../../../../shared/settings/dsh-local-gateway'
import {
  getOwnerNotSetUpLabel,
  getOwnerNotSetUpNote
} from '../../../../../shared/agent-usage/status-copy/owner-not-set-up-copy'
import { getProviderUsageStatusLabel } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { getEarlierReadingLabel } from '../../../../../shared/agent-usage/status-copy/earlier-reading-copy'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { formatApiSpend } from '../../../../../shared/agent-usage/display/api-spend-format'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { formatApiSpendText } from './usage-chip-title'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'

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

/** Compact shows the chip's "~$4.20 today"; Detailed labels it an API-key estimate with today's figures below. */
function getApiSpendRowState(
  spend: NonNullable<ProviderRateLimits['apiSpend']>,
  mode: StatusBarUsageMode | undefined,
  t: Translate
): UsageRosterRowState {
  const display = formatApiSpend(spend, getIntlLocale())
  if (mode !== 'verbose') {
    return { kind: 'unavailable', statusLabel: formatApiSpendText(display, t) }
  }
  const tokens = t('auto.components.status.bar.UsageRosterPanel.apiSpendTokens', '{{tokens}} tok', {
    tokens: formatContextTokenCount(spend.tokens)
  })
  return {
    kind: 'unavailable',
    statusLabel: t('auto.components.status.bar.UsageRosterPanel.apiKeyEstimate', 'API key · est.'),
    detail: t('auto.components.status.bar.UsageRosterPanel.apiSpendToday', 'today {{value}}', {
      value: display.tokens ? tokens : `${display.amount}${spend.tokens ? ` · ${tokens}` : ''}`
    })
  }
}

export function gatewayStatusLabel(status: DshGatewayStatus | 'checking', t: Translate): string {
  switch (status) {
    case 'checking':
      return t('auto.components.status.bar.StatusBar.gatewayChecking', 'Checking…')
    case 'connected':
      return t('auto.components.status.bar.StatusBar.gatewayConnected', 'Connected')
    case 'manual':
      return t(
        'auto.components.status.bar.StatusBar.gatewayManual',
        'Refresh and confirm the address to check the gateway'
      )
    case 'unauthorized':
      return t(
        'auto.components.status.bar.StatusBar.gatewayUnauthorized',
        'Gateway authentication failed'
      )
    case 'model-missing':
      return t(
        'auto.components.status.bar.StatusBar.gatewayModelMissing',
        'Model not listed by gateway'
      )
    case 'unverified':
      return t(
        'auto.components.status.bar.StatusBar.gatewayUnverified',
        'Cannot verify the gateway model list'
      )
    case 'unreachable':
      return t(
        'auto.components.status.bar.StatusBar.gatewayUnreachable',
        'Cannot connect to local gateway'
      )
  }
}

export function getUsageRosterRowState(
  provider: ProviderRateLimits,
  hasUsage: boolean,
  t: Translate = translate,
  mode?: StatusBarUsageMode
): UsageRosterRowState {
  const gateway = provider.usageMetadata?.dshGateway
  if (gateway) {
    const kind =
      provider.status === 'ok' ? 'usage' : provider.status === 'fetching' ? 'loading' : 'error'
    return {
      kind: gateway.status === 'manual' ? 'unavailable' : kind,
      statusLabel: gatewayStatusLabel(gateway.status, t),
      detail: `${t('auto.components.settings.DeepSeekAccountsSection.gatewayTitle', 'Local gateway')} · ${gateway.model}`
    }
  }
  if (hasUsage) {
    return {
      kind: 'usage',
      statusLabel: null,
      detail: getEarlierReadingLabel(provider, t, getIntlLocale())
    }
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
  if (provider.apiSpend) {
    return getApiSpendRowState(provider.apiSpend, mode, t)
  }
  const chatBilling = antigravityChatBillingSource(provider.usageMetadata?.chatBilledMethod, t)
  if (chatBilling) {
    return mode === 'verbose'
      ? { kind: 'unavailable', statusLabel: chatBilling.name, detail: chatBilling.detail }
      : { kind: 'unavailable', statusLabel: chatBilling.label }
  }
  if (provider.status === 'idle' || provider.status === 'fetching') {
    return {
      kind: 'loading',
      statusLabel: t('auto.components.status.bar.UsageRosterPanel.loadingUsage', 'Loading usage…')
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
