import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { previewAntigravityAccountSwitch } from '../../../../../../shared/agent-accounts/antigravity/antigravity-switch-preview'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getOptionalEmailAccountInlineLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { AccountSwitchPreviewRow } from '../account-switch-preview-row'

export function AntigravitySwitchPreviewSection({
  state,
  readings,
  pausedAccounts
}: {
  state: AntigravityAccountState
  readings: ReadonlyMap<string, ProviderRateLimits>
  pausedAccounts: AccountsPanePaused
}): React.JSX.Element | null {
  const available = Boolean(
    state.automaticSwitchSkipped && !state.agyAdcAuth && !state.agyUnifiedLogin
  )
  const cooldowns = useAppStore((s) =>
    available ? s.settings?.accountCooldowns?.antigravity : undefined
  )
  return available ? (
    <AntigravitySwitchPreviews
      state={state}
      readings={readings}
      cooldowns={cooldowns}
      pausedAccounts={pausedAccounts}
    />
  ) : null
}

export function AntigravitySwitchPreviews({
  state,
  readings,
  cooldowns,
  pausedAccounts
}: {
  state: AntigravityAccountState
  readings: ReadonlyMap<string, ProviderRateLimits>
  cooldowns: Readonly<Record<string, number>> | undefined
  pausedAccounts: AccountsPanePaused
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const fallback = t('accounts.antigravity.saved', 'Saved Google account')
  const name = (id: string) => {
    const account = state.accounts.find((entry) => entry.id === id)
    return account ? getOptionalEmailAccountInlineLabel(account, fallback) : fallback
  }
  const groups = [
    {
      group: 'gemini',
      label: t('accounts.switchPreview.agyGemini', 'Antigravity switch preview (Gemini)')
    },
    {
      group: '3p',
      label: t(
        'accounts.switchPreview.agyThirdParty',
        'Antigravity switch preview (Claude and GPT)'
      )
    },
    {
      group: 'all',
      label: t('accounts.switchPreview.agyOther', 'Antigravity switch preview (other models)')
    }
  ] as const
  return (
    <>
      {groups.map(({ group, label }) => (
        <AccountSwitchPreviewRow
          key={group}
          label={label}
          name={name}
          preview={previewAntigravityAccountSwitch({
            state,
            readings,
            cooldowns,
            isPaused: (id) => pausedAccounts.isPaused('antigravity', id),
            group,
            now
          })}
        />
      ))}
    </>
  )
}
