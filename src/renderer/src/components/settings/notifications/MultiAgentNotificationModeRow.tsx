import { useId } from 'react'
import { MessagesSquare } from 'lucide-react'
import {
  normalizeMultiAgentNotificationMode,
  type MultiAgentNotificationMode
} from '#shared/notifications/multi-agent-notification-policy'
import { Label } from '../../ui/label'
import { SettingsSegmentedControl } from '../form-controls/SettingsSegmentedControl'
import { useTranslate } from '@/i18n/use-translate'

type MultiAgentNotificationModeRowProps = {
  mode: MultiAgentNotificationMode | undefined
  onChange: (mode: MultiAgentNotificationMode) => void
}

export function MultiAgentNotificationModeRow({
  mode,
  onChange
}: MultiAgentNotificationModeRowProps): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const descriptionId = useId()
  const value = normalizeMultiAgentNotificationMode(mode)

  return (
    <div data-settings-row="" className="space-y-2 py-2">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <MessagesSquare className="size-4" />
          <Label id={labelId}>
            {t('settings.notifications.multiAgentMode.label', 'Multi-agent notifications')}
          </Label>
        </div>
        <p id={descriptionId} className="text-xs text-muted-foreground">
          {value === 'final-completion'
            ? t(
                'settings.notifications.multiAgentMode.descriptionFinalCompletion',
                'Show a live Working indicator while agents discuss or run subtasks, and notify once when everything finishes. Prompts needing your input always notify.'
              )
            : t(
                'settings.notifications.multiAgentMode.descriptionProgress',
                'Notify on intermediate replies and subtask updates as agents collaborate. Prompts needing your input always notify.'
              )}
        </p>
      </div>
      <SettingsSegmentedControl
        size="sm"
        ariaLabelledBy={labelId}
        ariaDescribedBy={descriptionId}
        value={value}
        onChange={onChange}
        options={[
          {
            value: 'progress',
            label: t('settings.notifications.multiAgentMode.options.progress', 'Detailed progress')
          },
          {
            value: 'final-completion',
            label: t(
              'settings.notifications.multiAgentMode.options.finalCompletion',
              'Final completion only'
            )
          }
        ]}
      />
    </div>
  )
}
