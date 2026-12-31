import { useId } from 'react'
import {
  MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES,
  type MultiAgentNotificationModeOverride
} from '#shared/notifications/multi-agent-notification-policy'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'

function groupModeLabel(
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

export function BotGroupNotificationModeField({
  value,
  disabled,
  onChange
}: {
  value: MultiAgentNotificationModeOverride
  disabled?: boolean
  onChange: (value: MultiAgentNotificationModeOverride) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <Label id={labelId}>
          {t('settings.notifications.multiAgentMode.label', 'Multi-agent notifications')}
        </Label>
        <Select
          value={value}
          disabled={disabled}
          onValueChange={(next) => {
            const choice = MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES.find((entry) => entry === next)
            if (choice !== undefined) {
              onChange(choice)
            }
          }}
        >
          <SelectTrigger size="xs" aria-labelledby={labelId} className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {groupModeLabel(choice, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'settings.notifications.multiAgentMode.overrideDescription',
          'Choose whether this chat follows Notification Settings or notifies only on final completion.'
        )}
      </p>
    </div>
  )
}
