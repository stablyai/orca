import {
  getProviderDisplayName,
  hasUsageData
} from '#shared/agent-usage/display/usage-provider-windows'
import { getEarlierReadingLabel } from '#shared/agent-usage/status-copy/earlier-reading-copy'
import { resolveStatusBarUsageTemplate } from '#shared/status-bar/status-bar-usage-format'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'
import { getUsageChipDescription } from './UsageErrorAlert'
import type { StatusBarUsageView } from './status-bar-usage-view'
import { formatApiSpendChipTitle, formatUsageChipTitle } from './usage-chip-title'
import { buildUsageFormatValues, renderUsageFormatTemplate } from './usage-format-template'
import { formatTraeUsageSummary } from './TraeUsageMeter'

export function UsagePreviewDescription(props: {
  view: StatusBarUsageView
  items: StatusBarUsageView['rosterProviders']
  mode: StatusBarUsageView['statusBarUsageMode']
  now: number
}): React.JSX.Element | null {
  const { view, items, mode, now } = props
  const t = useTranslate()
  const locale = useIntlLocale()
  const usageFormat = useAppStoreKey('statusBarUsageFormat')
  const display = view.usagePercentageDisplay
  const trae = view.traeUsage
  if (items.length === 0 && !trae) {
    if (!view.isEmptyUsageState || !view.showEmptyUsageCta) {
      return null
    }
    const host = view.remoteOwner?.label
    const label = host
      ? t('auto.components.status.bar.StatusBarUsageEmptyCta.remoteLabel', 'No usage on {{host}}', {
          host
        })
      : t(
          'auto.components.status.bar.StatusBarUsageEmptyCta.d663430cf9',
          'Configure usage tracking'
        )
    return <span className="sr-only">{label}</span>
  }
  const text = items.map((p) => {
    const name = getProviderDisplayName(p.provider)
    const hasData = hasUsageData(p) || Boolean(p.apiSpend)
    if (p.status === 'idle' || (p.status === 'fetching' && !hasData)) {
      return t('components.native-chat.usage.loading', 'Loading {{provider}} usage…', {
        provider: name
      })
    }
    if (p.apiSpend) {
      return formatApiSpendChipTitle(p, p.apiSpend, t, locale).replaceAll('\n', '. ')
    }
    const billing = antigravityChatBillingSource(p.usageMetadata?.chatBilledMethod, t)
    const desc = billing ? `${name} · ${billing.label}` : getUsageChipDescription(p, t)
    if (desc) {
      return desc
    }
    const template = resolveStatusBarUsageTemplate(usageFormat, p.provider)
    const out = template
      ? renderUsageFormatTemplate(
          template,
          buildUsageFormatValues(p, { display, now, locale, t })
        ).trim()
      : ''
    const sections = template ? [] : getStatusBarUsageSections(p, mode, t, now)
    const body = template
      ? !out || out.toLowerCase().includes(name.toLowerCase())
        ? out || name
        : `${name} ${out}`
      : sections.length
        ? sections.map((s) => formatUsageChipTitle(p, s, display, t)).join(', ')
        : formatUsageChipTitle(p, undefined, display, t)
    const earlier = getEarlierReadingLabel(p, t, locale)
    return earlier ? `${body}. ${earlier}` : body
  })

  const segments = trae ? [...text, formatTraeUsageSummary(trae, display, t)] : text
  const joined = segments.filter(Boolean).join('. ')

  return joined ? <span className="sr-only">{joined}</span> : null
}
