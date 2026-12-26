import { usageAfterReset } from '../../../../../shared/agent-usage/display/usage-after-reset'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getProviderDisplayName,
  getUsageWindowSections
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { PluginUsageReading } from '../../../../../shared/plugins/contributions/plugin-usage-provider-contribution'

export type PluginUsageRosterProvider = Omit<ProviderRateLimits, 'provider'> & {
  provider: `plugin:${string}`
  pluginLabel: string
  pluginName: string
  pluginIconSrc?: string
  accounts: { label: string; plan?: string; windows: PluginUsageWindow[] }[]
  windows: PluginUsageWindow[]
}

type PluginUsageWindow = RateLimitWindow & {
  key: string
  label: string
  rosterLabel: string
  amount?: PluginUsageReading['accounts'][number]['windows'][number]['amount']
  estimated?: boolean
}

export type UsageRosterProvider = ProviderRateLimits | PluginUsageRosterProvider

export function isPluginUsageProvider(
  provider: UsageRosterProvider
): provider is PluginUsageRosterProvider {
  return 'pluginLabel' in provider
}

export function usageRosterProviderName(
  provider: UsageRosterProvider,
  t: Translate = translate
): string {
  return isPluginUsageProvider(provider)
    ? `${provider.pluginLabel} · ${pluginUsageProviderSource(provider, t)}`
    : getProviderDisplayName(provider.provider)
}

export function pluginUsageProviderSource(
  provider: PluginUsageRosterProvider,
  t: Translate
): string {
  return t('auto.components.status.bar.UsageRosterPanel.pluginProvider', 'Plugin · {{name}}', {
    name: provider.pluginName
  })
}

export function toPluginUsageRosterProvider(
  reading: PluginUsageReading,
  pluginIconSrc?: string
): PluginUsageRosterProvider {
  const accounts = reading.accounts.map(({ label, plan, windows }) => ({
    label,
    plan,
    windows: windows.map((window) => ({
      key: JSON.stringify([label, window.label]),
      label: window.label,
      rosterLabel: reading.accounts.length === 1 ? window.label : `${label} · ${window.label}`,
      usedPercent: window.usedPercent,
      amount: window.amount,
      estimated: window.estimated,
      windowMinutes: 0,
      resetsAt: window.resetsAt ?? null,
      resetDescription: null
    }))
  }))
  return {
    provider: `plugin:${reading.pluginKey}:${reading.providerId}`,
    pluginLabel: reading.label,
    pluginName: reading.pluginName ?? reading.pluginKey,
    pluginIconSrc,
    accounts,
    windows: reading.status === 'unavailable' ? [] : accounts.flatMap(({ windows }) => windows),
    session: null,
    weekly: null,
    updatedAt: reading.observedAt,
    status: reading.status,
    error: reading.error ?? null
  }
}

export function pluginHeadline(p: PluginUsageRosterProvider) {
  return p.windows.reduce<PluginUsageWindow | undefined>(
    (top, window) => (!top || window.usedPercent > top.usedPercent ? window : top),
    undefined
  )
}

export function rosterAfterReset(p: UsageRosterProvider, now: number): UsageRosterProvider {
  if (!isPluginUsageProvider(p)) {
    return usageAfterReset(p, now)
  }
  const accounts = p.accounts.map((account) => ({
    ...account,
    windows: usageAfterReset({ session: null, weekly: null, buckets: account.windows }, now).buckets
  }))
  return {
    ...p,
    accounts,
    windows: p.status === 'unavailable' ? [] : accounts.flatMap((account) => account.windows)
  }
}

export function pluginUsageStatus(p: PluginUsageRosterProvider, t: Translate): string | null {
  if (p.status === 'error' || p.status === 'unavailable') {
    return (
      p.error ||
      t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable')
    )
  }
  if (p.windows.length) {
    return null
  }
  return p.status === 'idle' || p.status === 'fetching'
    ? t('auto.components.status.bar.UsageRosterPanel.loadingUsage', 'Loading usage…')
    : t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')
}

export function rosterClockTimes(provider: UsageRosterProvider) {
  if (isPluginUsageProvider(provider)) {
    return provider.windows.map((w) => w.resetsAt)
  }
  const resets = getUsageWindowSections(provider).flatMap((section) =>
    section.window ? [section.window.resetsAt] : []
  )
  const retryAtMs = provider.status === 'error' ? provider.usageMetadata?.retryAtMs : undefined
  return typeof retryAtMs === 'number' && Number.isFinite(retryAtMs)
    ? [...resets, retryAtMs]
    : resets
}
