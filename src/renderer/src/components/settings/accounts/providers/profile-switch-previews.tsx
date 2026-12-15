import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import { previewProfileSwitches } from '../../../../../../shared/agent-accounts/profile-switch-preview'
import { AccountSwitchPreviewRow } from '../account-switch-preview-row'
import type { AccountsPanePaused } from '../accounts-pane-types'

export type ProfileSwitchSettings = {
  pausedAccounts: Pick<AccountsPanePaused, 'isPaused'>
  cooldowns: Readonly<Record<string, number>> | undefined
}

export function ProfileSwitchPreviews({
  provider,
  state,
  pausedAccounts,
  cooldowns
}: ProfileSwitchSettings & {
  provider: ManagedDataAccountProvider
  state: ManagedDataAccountsState
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const entries = previewProfileSwitches(
    provider,
    state,
    (id) => pausedAccounts.isPaused(provider, id),
    cooldowns,
    now
  )
  return (
    <>
      {entries.map(({ integration, preview }) => (
        <AccountSwitchPreviewRow
          key={integration ?? ''}
          label={
            provider === 'devin'
              ? t('accounts.switchPreview.devin', 'Devin switch preview')
              : integration
                ? t(
                    'accounts.switchPreview.openCode',
                    'OpenCode switch preview ({{integration}})',
                    { integration }
                  )
                : t(
                    'accounts.switchPreview.openCodeDefault',
                    'OpenCode switch preview (models without an integration prefix)'
                  )
          }
          preview={preview}
          name={(id) => state.accounts.find((a) => a.id === id)?.label ?? id}
          explanation={t(
            'accounts.switchPreview.profiles',
            'Only new chats move to the next profile. Existing chats keep their original profile.'
          )}
        />
      ))}
    </>
  )
}
