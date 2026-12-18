import { ListRow } from '../components/list/ListGroup'
import type { Translate } from '../i18n/mobile-i18n'
import type { HostChatSettingKey, HostChatSettings } from './host-chat-settings-model'
import { SettingsNote, SettingsSection } from './settings-screen-frame'

export type WriteNotice = 'failed' | 'unconfirmed' | 'unconfirmedReported'
export type RetryWrite = { key: HostChatSettingKey; value: HostChatSettings[HostChatSettingKey] }

function WriteFailedNote({ t }: { t: Translate }) {
  return (
    <SettingsNote error>
      {t(
        'settings.hostChatSettings.writeFailed',
        'This computer didn’t save the change. Try again.'
      )}
    </SettingsNote>
  )
}

function WriteUnconfirmedNote({
  t,
  reported,
  stale,
  pending
}: {
  t: Translate
  reported: boolean
  stale: boolean
  pending: boolean
}) {
  return (
    <SettingsNote error>
      {reported
        ? t(
            'settings.hostChatSettings.writeUnconfirmedReported',
            'This computer didn’t confirm the change. Showing the last setting it reported.'
          )
        : stale
          ? t(
              'settings.hostChatSettings.writeUnconfirmedStale',
              'This computer didn’t confirm the change, and its settings couldn’t be reloaded. Reopen this screen to check.'
            )
          : pending
            ? t(
                'settings.hostChatSettings.writeUnconfirmedChecking',
                'This computer didn’t confirm the change. Checking its settings…'
              )
            : t(
                'settings.hostChatSettings.writeUnconfirmed',
                'This computer didn’t confirm the change. Showing the settings it reports now.'
              )}
    </SettingsNote>
  )
}

export function WriteNoticeSection({
  t,
  notice,
  rereadPending,
  readFailed,
  saving,
  retries,
  onRetry
}: {
  t: Translate
  notice: WriteNotice | null
  rereadPending: boolean
  readFailed: boolean
  saving: boolean
  retries: readonly RetryWrite[]
  onRetry: (retries: readonly RetryWrite[]) => void
}) {
  if (notice === null) {
    return null
  }
  const note =
    notice === 'failed' ? (
      <WriteFailedNote t={t} />
    ) : (
      <WriteUnconfirmedNote
        t={t}
        reported={notice === 'unconfirmedReported'}
        stale={readFailed}
        pending={rereadPending}
      />
    )
  if (retries.length === 0) {
    return note
  }
  return (
    <SettingsSection footer={note}>
      <ListRow
        title={t('common.retry', 'Retry')}
        accent
        disabled={saving}
        onPress={() => onRetry(retries)}
        testID="host-chat-settings-write-retry"
      />
    </SettingsSection>
  )
}
