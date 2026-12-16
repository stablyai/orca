import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNow } from '@/lib/window-activity/use-now'
import { renderUsageFormatTemplate } from './usage-format-template'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import type { KimiBalance } from '../../../../../shared/agent-usage/kimi-api'

export function money(value: number, t: Translate) {
  if (value !== 0 && Math.abs(value) < 0.01) {
    return (value < 0 ? '−' : '') + t('kimiApi.subcent', '< ¥0.01')
  }
  return formatCurrencyAmount(value, 'CNY')
}

export function useStale(balance?: KimiBalance | null) {
  const now = useNow(60_000, balance?.updatedAt != null)
  if (!balance) {
    return false
  }
  return (
    Boolean(balance.error) || (balance.updatedAt !== null && now - balance.updatedAt > 16 * 60_000)
  )
}

export function KimiChip({ balance, footer = false }: { balance: KimiBalance; footer?: boolean }) {
  const template = useAppStoreKey('statusBarUsageFormat')?.template
  const stale = useStale(balance)
  const t = useTranslate()
  const { entry } = balance
  const amount = stale
    ? entry
      ? t('kimiApi.stale', 'Stale')
      : '!'
    : entry
      ? money(entry.total, t)
      : '—'
  const custom =
    footer && !stale && template?.includes('{balance}')
      ? renderUsageFormatTemplate(template, {
          balance: amount,
          provider: 'Kimi API',
          plan: '',
          buckets: '',
          session: '',
          weekly: '',
          monthly: ''
        })
      : null
  const formatted = custom && !custom.includes('{') && custom.includes(amount) ? custom : null
  return (
    <span
      data-kimi-chip=""
      title={t('kimiApi.title', 'Kimi API')}
      className="inline-flex items-center gap-[5px] whitespace-nowrap tabular-nums"
    >
      {footer ? <AgentIcon agent="kimi" size={12} /> : t('kimiApi.title', 'Kimi API')}
      <span className={stale || entry?.total === 0 ? 'text-destructive' : undefined}>
        {formatted ?? amount}
      </span>
      {entry && entry.toppedUp < 0 && (
        <span className="text-destructive">{t('kimiApi.debt', 'Debt')}</span>
      )}
    </span>
  )
}
