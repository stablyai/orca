import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { previewCodexAccountSwitch } from '../../../../../../shared/agent-accounts/codex/codex-switch-preview'
import { getManagedAccountDisplayName } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroupDisclosure } from '../../section-layout/SettingsGroupDisclosure'
import type { AccountsPanePaused, AccountsPaneSectionModel } from '../accounts-pane-types'

export function CodexSwitchPreviewRow({
  settings,
  activeCodexAccountId,
  codexAccountUsage,
  accountOrder,
  pausedAccounts
}: Pick<
  AccountsPaneSectionModel,
  'settings' | 'activeCodexAccountId' | 'codexAccountUsage' | 'accountOrder'
> & {
  pausedAccounts: AccountsPanePaused
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const preview = previewCodexAccountSwitch({
    accounts: settings.codexManagedAccounts,
    order: accountOrder?.value.codex,
    activeId: activeCodexAccountId,
    isPaused: (id) => pausedAccounts.isPaused('codex', id),
    cooldowns: settings.accountCooldowns?.codex,
    observations: codexAccountUsage,
    now
  })
  const name = (id: string) =>
    getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'codex', id) ??
    settings.codexManagedAccounts.find((account) => account.id === id)?.email
  const label = t('accounts.codexSwitchPreview.title', 'Codex switch preview')
  const summary = preview.next
    ? preview.next.quotaKnown
      ? t('accounts.codexSwitchPreview.next', 'First to check: {{account}}', {
          account: name(preview.next.id)
        })
      : t(
          'accounts.codexSwitchPreview.nextUnknown',
          'First to check: {{account}} (quota unknown)',
          {
            account: name(preview.next.id)
          }
        )
    : preview.skipped.length
      ? t('accounts.codexSwitchPreview.noneEligible', 'No eligible backup in the current snapshot.')
      : t('accounts.codexSwitchPreview.noBackup', 'No other saved Codex account.')
  const detail = preview.next
    ? t(
        'accounts.codexSwitchPreview.checks',
        'After a confirmed limit, Orca checks sign-in, session history access, and quota as needed.'
      )
    : null
  if (!preview.skipped.length) {
    return (
      <SettingsRow
        label={label}
        description={
          <span className="[overflow-wrap:anywhere]">
            {summary} {detail}
          </span>
        }
        control={null}
      />
    )
  }
  const reasons = {
    wsl: t('accounts.codexSwitchPreview.reason.wsl', 'WSL account'),
    paused: t('accounts.codexSwitchPreview.reason.paused', 'Paused for automatic switching'),
    'signed-out': t('accounts.codexSwitchPreview.reason.signedOut', 'Sign-in required'),
    cooldown: t('accounts.codexSwitchPreview.reason.cooldown', 'Waiting for quota reset'),
    spent: t('accounts.codexSwitchPreview.reason.spent', 'Cached quota exhausted'),
    'stale-token': t('accounts.codexSwitchPreview.reason.staleToken', 'Recent sign-in check failed')
  }
  return (
    <SettingsGroupDisclosure
      label={label}
      summary={<span className="[overflow-wrap:anywhere]">{summary}</span>}
    >
      <div className="space-y-2 pb-3 text-settings-detail text-muted-foreground">
        {detail && <p>{detail}</p>}
        <ul className="space-y-1">
          {preview.skipped.map(({ id, reason }) => (
            <li key={id} className="[overflow-wrap:anywhere]">
              {t('accounts.codexSwitchPreview.skipped', '{{account}} · {{reason}}', {
                account: name(id),
                reason: reasons[reason]
              })}
            </li>
          ))}
        </ul>
      </div>
    </SettingsGroupDisclosure>
  )
}
