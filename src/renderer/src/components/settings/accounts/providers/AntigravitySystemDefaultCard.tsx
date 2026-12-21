import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, AccountUsageDetails } from '../account-card-usage'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export function AntigravityAdcCard({ chatsOnAgy }: { chatsOnAgy: boolean }): React.JSX.Element {
  const t = useTranslate()
  const copy = chatsOnAgy
    ? t(
        'accounts.antigravity.adcAuth',
        'AGY_ADC_AUTH is set, so agy and chats use gcloud · unset it to use a Google account'
      )
    : t(
        'accounts.antigravity.adcAuthTerminal',
        'AGY_ADC_AUTH is set, so agy in the terminal uses gcloud · unset it to use a Google account'
      )
  const env = t('accounts.antigravity.environment', 'Environment')
  return (
    <AccountCard
      title={t('accounts.antigravity.adcTitle', 'gcloud credentials')}
      tags={<AccountCardTag tone="runtime">{env}</AccountCardTag>}
      detail={<span className="min-w-0">{copy}</span>}
    />
  )
}

export function AntigravitySystemDefaultCard(p: {
  active: boolean
  readOnly: boolean
  email: string | null
  runtimeLabel: string
  limits?: ProviderRateLimits
  error: React.ReactNode
  selecting: boolean
  busy: boolean
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const sys = t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
  const title = p.email
    ? t('accounts.antigravity.systemDefaultNamed', 'System default: {{value0}}', {
        value0: p.email
      })
    : sys
  const copy = t(
    'accounts.antigravity.systemDefaultDetail',
    'Use the Antigravity login on {{value0}}.',
    { value0: p.runtimeLabel }
  )
  const limits = p.active ? p.limits : undefined
  return (
    <AccountCard
      title={title}
      label={joinAccountDetails([t('accounts.antigravity.title', 'Antigravity'), sys, p.email])}
      active={p.active}
      selecting={p.selecting}
      selectDisabled={p.busy}
      usage={
        limits && (
          <AccountCardUsage provider="antigravity" reading={limits} isRefreshing={false} t={t} />
        )
      }
      info={limits && <AccountUsageDetails limits={limits} />}
      detail={p.error ?? <span className="truncate">{copy}</span>}
      onSelect={p.readOnly ? undefined : p.onSelect}
    />
  )
}
