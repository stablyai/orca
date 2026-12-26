import { ListRow } from '../components/list/ListGroup'
import type { Translate } from '../i18n/mobile-i18n'
import { SettingsNote, SettingsSection } from './settings-screen-frame'

/** Why a change isn't shown as saved; `stale` when the computer's value couldn't be read since. */
export function HostChatWriteNote({
  t,
  kind,
  stale
}: {
  t: Translate
  kind: 'failed' | 'unconfirmed' | null
  stale: boolean
}) {
  if (kind === null) {
    return null
  }
  return (
    <SettingsNote error>
      {kind === 'failed'
        ? t(
            'settings.hostChatSettings.writeFailed',
            'This computer didn’t save the change. Try again.'
          )
        : stale
          ? t(
              'settings.hostChatSettings.writeUnconfirmedStale',
              'This computer didn’t confirm the change, and its settings couldn’t be reloaded. Reopen this screen to check.'
            )
          : t(
              'settings.hostChatSettings.writeUnconfirmed',
              'This computer didn’t confirm the change. Showing the settings it reports now.'
            )}
    </SettingsNote>
  )
}

export function HostChatRereadRow({ t, onPress }: { t: Translate; onPress: () => void }) {
  return (
    <SettingsSection>
      <ListRow
        title={t('common.retry', 'Retry')}
        accent
        onPress={onPress}
        testID="host-chat-settings-reread"
      />
    </SettingsSection>
  )
}
