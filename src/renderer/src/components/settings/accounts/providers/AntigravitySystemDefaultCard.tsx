import { useTranslate } from '@/i18n/use-translate'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { agyAccountView } from './antigravity-account-view'
import { AccountCard, AccountCardTag } from '../account-card'
import { AccountCardUsage, AccountUsageDetails } from '../account-card-usage'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export function AntigravityAdcCard({ chatsOnAgy }: { chatsOnAgy: boolean }): React.JSX.Element {
  const t = useTranslate()
  const env = t('accounts.antigravity.environment', 'Environment')
  const title = t('accounts.antigravity.adcTitle', 'gcloud credentials')
  const copy = chatsOnAgy
    ? t(
        'accounts.antigravity.adcAuth',
        'AGY_ADC_AUTH is set, so agy and chats use gcloud · unset it to use a Google account'
      )
    : t(
        'accounts.antigravity.adcAuthTerminal',
        'AGY_ADC_AUTH is set, so agy in the terminal uses gcloud · unset it to use a Google account'
      )
  const tags = <AccountCardTag tone="runtime">{env}</AccountCardTag>
  return <AccountCard title={title} tags={tags} detail={<span className="min-w-0">{copy}</span>} />
}
type SysProps = {
  state: AntigravityAccountState
  view: ReturnType<typeof agyAccountView>
  runtimeLabel?: string
  error: React.ReactNode
  selecting: boolean
  busy: boolean
  onSelect: () => void
}
export function AntigravitySystemDefaultCard(p: SysProps): React.JSX.Element {
  const t = useTranslate()
  const sys = t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
  const active = !p.state.agyAdcAuth && p.state.selectedAccountId === null
  const email = p.view.systemDefaultEmail
  const host = p.runtimeLabel ?? t('accounts.antigravity.thisHost', 'this host')
  const title = email
    ? t('accounts.antigravity.systemDefaultNamed', 'System default: {{value0}}', { value0: email })
    : sys
  const copy = t(
    'accounts.antigravity.systemDefaultDetail',
    'Use the Antigravity login on {{value0}}.',
    { value0: host }
  )
  const limits = active ? p.view.systemLimits : undefined
  const label = joinAccountDetails([t('accounts.antigravity.title', 'Antigravity'), sys, email])
  const u = limits && (
    <AccountCardUsage provider="antigravity" reading={limits} isRefreshing={false} t={t} />
  )
  return (
    <AccountCard
      title={title}
      label={label}
      active={active}
      selecting={p.selecting}
      selectDisabled={p.busy}
      usage={u}
      info={limits && <AccountUsageDetails limits={limits} />}
      detail={p.error ?? <span className="truncate">{copy}</span>}
      onSelect={p.state.readOnlySystemDefault ? undefined : p.onSelect}
    />
  )
}
