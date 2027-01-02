import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { Switch } from '../../ui/switch'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

/** Heads an open provider's accounts with its own automatic switching choice. */
export function ProviderAutoSwitchLine({
  provider,
  model: { accountRuntime, switchingProviders },
  canRotate
}: {
  provider: AutomaticAccountSwitchProvider
  model: Pick<AccountsPaneSectionModel, 'accountRuntime' | 'switchingProviders'>
  /** Whether there are two or more accounts to switch between here. */
  canRotate: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  // Accounts inside WSL never switch by themselves. OpenCode, Devin and Muse show this computer's own in every view.
  const showsWsl =
    accountRuntime.runtime !== 'host' &&
    (provider === 'codex' || provider === 'claude' || provider === 'antigravity')
  if (showsWsl || !switchingProviders) {
    return null
  }
  const off = switchingProviders.isOff(provider)
  // An off choice stays in view with fewer accounts, so it can be undone.
  if (!canRotate && !off) {
    return null
  }
  return (
    <div className="flex min-h-5 items-center justify-between gap-3 pb-2 text-xs text-muted-foreground">
      <span>{t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}</span>
      <label className="flex min-h-5 cursor-pointer items-center gap-1.5 select-none">
        {t('accounts.directory.autoShort', 'Auto-switch')}
        <Switch
          size="compact"
          aria-label={t('accounts.automaticSwitch.forProvider', 'Auto-switch for {{value0}}', {
            value0: getAgentLabel(provider)
          })}
          checked={!off}
          onCheckedChange={(on) => switchingProviders.save(provider, on)}
        />
      </label>
    </div>
  )
}
