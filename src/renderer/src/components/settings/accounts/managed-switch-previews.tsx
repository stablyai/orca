import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { previewCodexAccountSwitch } from '../../../../../shared/agent-accounts/codex/codex-switch-preview'
import { previewManagedAccountSwitch } from '../../../../../shared/agent-accounts/managed-account-switch-preview'
import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { AccountSwitchPreviewRow } from './account-switch-preview-row'
import type { AccountsPanePaused, AccountsPaneSectionModel } from './accounts-pane-types'

export function ManagedSwitchPreviews({
  model,
  pausedAccounts
}: {
  model: AccountsPaneSectionModel
  pausedAccounts: AccountsPanePaused
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const { settings, accountOrder, claudeAccounts } = model
  const codex =
    model.codexAccountsLoaded &&
    previewCodexAccountSwitch({
      accounts: settings.codexManagedAccounts,
      order: accountOrder?.value.codex,
      activeId: model.activeCodexAccountId,
      isPaused: (id) => pausedAccounts.isPaused('codex', id),
      cooldowns: settings.accountCooldowns?.codex,
      observations: model.codexAccountUsage,
      now
    })
  const claude = (modelWindow?: 'fableWeekly') =>
    previewManagedAccountSwitch({
      accounts: settings.claudeManagedAccounts.map((account) => {
        const summary = claudeAccounts.accounts.find(({ id }) => id === account.id)
        return {
          ...account,
          host: account.managedAuthRuntime !== 'wsl',
          runsOnSystemDefault: summary?.runsOnSystemDefault,
          needsSignIn: summary?.needsSignIn
        }
      }),
      order: accountOrder?.value.claude,
      activeId: claudeAccounts.activeAccountIdsByRuntime
        ? claudeAccounts.activeAccountIdsByRuntime.host
        : claudeAccounts.activeAccountId,
      isPaused: (id) => pausedAccounts.isPaused('claude', id),
      cooldowns: settings.accountCooldowns?.claude,
      observations: model.claudeAccountUsage,
      systemDefaultId: HOST_SYSTEM_DEFAULT_USAGE_IDS.claude,
      modelWindow,
      now
    })
  const codexName = (id: string) =>
    getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'codex', id) ??
    settings.codexManagedAccounts.find((account) => account.id === id)?.email ??
    id
  const claudeName = (id: string) =>
    getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', id) ??
    settings.claudeManagedAccounts.find((account) => account.id === id)?.email ??
    id
  return (
    <>
      {codex && (
        <AccountSwitchPreviewRow
          label={t('accounts.switchPreview.codex', 'Codex switch preview')}
          preview={codex}
          name={codexName}
        />
      )}
      {model.claudeAccountsLoaded && (
        <>
          <AccountSwitchPreviewRow
            label={t('accounts.switchPreview.claude', 'Claude switch preview')}
            preview={claude()}
            name={claudeName}
          />
          <AccountSwitchPreviewRow
            label={t('accounts.switchPreview.claudeFable', 'Claude Fable switch preview')}
            preview={claude('fableWeekly')}
            name={claudeName}
          />
        </>
      )}
    </>
  )
}
