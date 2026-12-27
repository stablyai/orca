import { Timer } from 'lucide-react'
import {
  DEFAULT_LONG_RUNNING_COMMAND_SECONDS,
  MAX_LONG_RUNNING_COMMAND_SECONDS,
  MIN_LONG_RUNNING_COMMAND_SECONDS
} from '#shared/notifications/long-running-command'
import type { NotificationSettings } from '#shared/notifications/notification-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { NumberField } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { getLongRunningCommandSearchEntry } from './local-notifications-search'
import { NotificationSettingToggle } from './NotificationSettingToggle'

type LongRunningCommandSettingProps = {
  notificationSettings: NotificationSettings
  onUpdateNotificationSettings: (updates: Partial<NotificationSettings>) => Promise<void>
}

export function LongRunningCommandSetting({
  notificationSettings,
  onUpdateNotificationSettings
}: LongRunningCommandSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getLongRunningCommandSearchEntry(t)
  const { enabled, longRunningCommand, longRunningCommandSeconds } = notificationSettings
  return (
    <SearchableSetting {...entry} id={entry.targetSectionId} forceVisible>
      <NotificationSettingToggle
        icon={<Timer className="size-4" />}
        label={entry.title}
        description={entry.description}
        checked={longRunningCommand}
        disabled={!enabled}
        onToggle={() =>
          void onUpdateNotificationSettings({ longRunningCommand: !longRunningCommand })
        }
      />
      {longRunningCommand ? (
        <SettingsGroupNestedRows>
          <NumberField
            label={t('settings.notifications.longRunningCommand.threshold', 'Threshold')}
            value={longRunningCommandSeconds}
            defaultValue={DEFAULT_LONG_RUNNING_COMMAND_SECONDS}
            min={MIN_LONG_RUNNING_COMMAND_SECONDS}
            max={MAX_LONG_RUNNING_COMMAND_SECONDS}
            integer
            suffix={t('settings.notifications.longRunningCommand.seconds', 'seconds')}
            disabled={!enabled}
            onChange={(seconds) =>
              void onUpdateNotificationSettings({ longRunningCommandSeconds: seconds })
            }
          />
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
