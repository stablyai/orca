import { useTranslate } from '@/i18n/use-translate'
import type { AccountSwitchPreview } from '../../../../../shared/agent-accounts/account-switch-preview'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'

export function AccountSwitchPreviewRow({
  label,
  preview,
  name,
  explanation
}: {
  label: string
  preview: AccountSwitchPreview
  name: (id: string) => string
  explanation?: string
}): React.JSX.Element {
  const t = useTranslate()
  const summary = preview.next
    ? preview.next.quotaKnown
      ? t('accounts.switchPreview.next', 'First to check: {{account}}', {
          account: name(preview.next.id)
        })
      : t('accounts.switchPreview.nextUnknown', 'First to check: {{account}} (quota unknown)', {
          account: name(preview.next.id)
        })
    : preview.skipped.length
      ? t('accounts.switchPreview.noneEligible', 'No eligible backup in the current snapshot.')
      : t('accounts.switchPreview.noBackup', 'No other saved account.')
  const detail = preview.next
    ? (explanation ??
      t(
        'accounts.switchPreview.checks',
        'After a confirmed limit, Orca checks sign-in, session history access, and quota as needed.'
      ))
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
    integration: t('accounts.switchPreview.reason.integration', 'Integration unavailable'),
    wsl: t('accounts.switchPreview.reason.wsl', 'WSL account'),
    paused: t('accounts.switchPreview.reason.paused', 'Paused for automatic switching'),
    'signed-out': t('accounts.switchPreview.reason.signedOut', 'Sign-in required'),
    cooldown: t('accounts.switchPreview.reason.cooldown', 'Waiting for quota reset'),
    spent: t('accounts.switchPreview.reason.spent', 'Cached quota exhausted'),
    'same-login': t('accounts.switchPreview.reason.sameLogin', 'Uses the current login'),
    'stale-token': t('accounts.switchPreview.reason.staleToken', 'Recent sign-in check failed')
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
              {t('accounts.switchPreview.skipped', '{{account}} · {{reason}}', {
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
