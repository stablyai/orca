import {
  MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES,
  normalizeMultiAgentNotificationModeOverride,
  type MultiAgentNotificationModeOverride
} from '#shared/notifications/multi-agent-notification-policy'
import type { Bot } from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsInsetRow } from './BotSettingsRows'

function modeLabel(
  mode: MultiAgentNotificationModeOverride,
  t: ReturnType<typeof useTranslate>
): string {
  if (mode === 'progress') {
    return t('settings.notifications.multiAgentMode.options.progress', 'Detailed progress')
  }
  if (mode === 'final-completion') {
    return t(
      'settings.notifications.multiAgentMode.options.finalCompletion',
      'Final completion only'
    )
  }
  return t('settings.notifications.multiAgentMode.options.inherit', 'Use global default')
}

export function BotMultiAgentNotificationModeRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const value = normalizeMultiAgentNotificationModeOverride(bot.notifications.multiAgentMode)
  const label = t('settings.notifications.multiAgentMode.label', 'Multi-agent notifications')

  return (
    <SettingsInsetRow
      title={label}
      detail={t(
        'settings.notifications.multiAgentMode.overrideDescription',
        'Choose whether this chat follows Notification Settings or notifies only on final completion.'
      )}
      wrapDetail
      wrapEnd="select"
      end={
        <Select
          value={value}
          onValueChange={(next) => {
            const choice = MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES.find((entry) => entry === next)
            if (choice === undefined) {
              return
            }
            const { multiAgentMode: _previous, ...baseNotifications } = bot.notifications
            void update({
              notifications:
                choice === 'inherit'
                  ? baseNotifications
                  : { ...baseNotifications, multiAgentMode: choice }
            })
          }}
        >
          <SelectTrigger size="xs" aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {modeLabel(choice, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
