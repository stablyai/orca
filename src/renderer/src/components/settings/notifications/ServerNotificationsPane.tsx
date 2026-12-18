import { Bot, BotMessageSquare, MessageCircleQuestion, Siren } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { HostNotificationSettings } from '../../../../../shared/notifications/notification-settings-types'
import { Button } from '../../ui/button'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'
import { NotificationSettingToggle } from './NotificationSettingToggle'

/** Absent bot switches mean an older host, which would refuse to write them. */
type ServerNotificationSettings = Omit<
  HostNotificationSettings,
  'botTaskComplete' | 'botNeedsInput'
> &
  Partial<Pick<HostNotificationSettings, 'botTaskComplete' | 'botNeedsInput'>>

function readHostNotificationSettings(
  settings: HostSettingsReply
): ServerNotificationSettings | undefined {
  const value = settings.hostNotifications
  return value &&
    typeof value.enabled === 'boolean' &&
    typeof value.agentTaskComplete === 'boolean' &&
    typeof value.agentNeedsInput === 'boolean' &&
    typeof value.terminalBell === 'boolean'
    ? {
        enabled: value.enabled,
        agentTaskComplete: value.agentTaskComplete,
        agentNeedsInput: value.agentNeedsInput,
        botTaskComplete: value.botTaskComplete,
        botNeedsInput: value.botNeedsInput,
        terminalBell: value.terminalBell
      }
    : undefined
}

/** A server's own switches: they decide which of its agents' alerts it sends, including phone pushes. */
export function ServerNotificationsPane({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useAppStateValue(
    (state) => state.runtimeEnvironments.find((entry) => entry.id === environmentId)?.name
  )
  const host = hostName ?? t('components.settings.notifications.server.fallbackHost', 'this server')
  const { setting, update, retry } = useServerSettingValue({
    environmentId,
    read: readHostNotificationSettings,
    updateFailedMessage: t(
      'components.settings.notifications.server.updateFailed',
      "Couldn't update notifications on {{host}}.",
      { host }
    )
  })
  const values = setting.state === 'ready' ? setting.value : null
  const toggle = (key: keyof HostNotificationSettings): void => {
    if (values) {
      void update({ hostNotifications: { [key]: !values[key] } })
    }
  }
  return (
    <SettingsGroup>
      {setting.state === 'error' && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 py-2 text-xs text-muted-foreground"
        >
          <span>
            {t(
              'components.settings.notifications.server.loadFailed',
              "Couldn't load notifications from {{host}}.",
              { host }
            )}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            {t('components.settings.notifications.server.retry', 'Try again')}
          </Button>
        </div>
      )}
      <NotificationSettingToggle
        label={t('auto.components.settings.NotificationsPane.9c41a0d367', 'Enable notifications')}
        description={
          setting.state === 'unsupported'
            ? t(
                'components.settings.notifications.server.unsupported',
                'Update Orca on {{host}} to change its notifications here.',
                { host }
              )
            : t(
                'components.settings.notifications.server.enabledDescription',
                'Alerts {{host}} sends for its agents and terminals, including pushes to your phones.',
                { host }
              )
        }
        checked={values?.enabled ?? false}
        disabled={!values}
        onToggle={() => toggle('enabled')}
      />
      <NotificationSettingToggle
        icon={<Bot className="size-4" />}
        label={t('auto.components.settings.NotificationsPane.0acae1066d', 'Agent task complete')}
        description={t(
          'auto.components.settings.NotificationsPane.55f901a59b',
          'A coding agent finishes and becomes idle.'
        )}
        checked={values?.agentTaskComplete ?? false}
        disabled={!values?.enabled}
        onToggle={() => toggle('agentTaskComplete')}
      />
      <NotificationSettingToggle
        icon={<MessageCircleQuestion className="size-4" />}
        label={t('auto.components.settings.NotificationsPane.05f5c5ab50', 'Agent needs input')}
        description={t(
          'auto.components.settings.NotificationsPane.e1b1724793',
          'A coding agent asks for permission or has a question.'
        )}
        checked={values?.agentNeedsInput ?? false}
        disabled={!values?.enabled}
        onToggle={() => toggle('agentNeedsInput')}
      />
      {values?.botTaskComplete !== undefined && (
        <>
          <NotificationSettingToggle
            icon={<BotMessageSquare className="size-4" />}
            label={t('settings.notifications.botTaskComplete.label', 'Bot task complete')}
            description={t(
              'settings.notifications.botTaskComplete.description',
              'A bot finishes a reply or task in its chat.'
            )}
            checked={values.botTaskComplete}
            disabled={!values.enabled}
            onToggle={() => toggle('botTaskComplete')}
          />
          <NotificationSettingToggle
            icon={<MessageCircleQuestion className="size-4" />}
            label={t('settings.notifications.botNeedsInput.label', 'Bot needs input')}
            description={t(
              'settings.notifications.botNeedsInput.description',
              'A bot asks for permission or has a question.'
            )}
            checked={values.botNeedsInput ?? false}
            disabled={!values.enabled}
            onToggle={() => toggle('botNeedsInput')}
          />
        </>
      )}
      <NotificationSettingToggle
        icon={<Siren className="size-4" />}
        label={t('auto.components.settings.NotificationsPane.6bc7bd7b6e', 'Terminal bell')}
        description={t(
          'auto.components.settings.NotificationsPane.b6fc369244',
          'A background terminal emits a bell character.'
        )}
        checked={values?.terminalBell ?? false}
        disabled={!values?.enabled}
        onToggle={() => toggle('terminalBell')}
      />
    </SettingsGroup>
  )
}
