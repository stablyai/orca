import type { Translate } from '../i18n/mobile-i18n'
import { SettingsNote } from './settings-screen-frame'

export function WriteFailedNote({ t }: { t: Translate }) {
  return (
    <SettingsNote error>
      {t(
        'settings.hostChatSettings.writeFailed',
        'This computer didn’t save the change. Try again.'
      )}
    </SettingsNote>
  )
}

export function WriteUnconfirmedNote({
  t,
  reported,
  stale
}: {
  t: Translate
  reported: boolean
  stale: boolean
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
          : t(
              'settings.hostChatSettings.writeUnconfirmed',
              'This computer didn’t confirm the change. Showing the settings it reports now.'
            )}
    </SettingsNote>
  )
}
