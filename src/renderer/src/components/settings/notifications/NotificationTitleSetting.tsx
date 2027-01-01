import { useId } from 'react'
import { Heading } from 'lucide-react'
import { agentNotificationTitle } from '#shared/notifications/agent-notification-title'
import type { AgentNotificationTitleFormat } from '#shared/notifications/notification-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { agentNotificationTitleSetting } from './local-notifications-search'

export function NotificationTitleSetting({
  value = 'workspace',
  disabled,
  onChange
}: {
  value?: AgentNotificationTitleFormat
  disabled: boolean
  onChange: (value: AgentNotificationTitleFormat) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const previewId = useId()
  const entry = agentNotificationTitleSetting(t)
  const preview = agentNotificationTitle(
    value,
    'Orca / main',
    t('settings.notifications.agentTitle.example', 'Fix sign-in'),
    `Codex ${t('notifications.agentStatus.finished', 'finished')}`
  )
  return (
    <SearchableSetting {...entry} id={entry.targetSectionId} className="space-y-2 py-2">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <Heading className="size-4" aria-hidden />
          <Label id={labelId}>{entry.title}</Label>
        </div>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next === 'workspace' || next === 'session' || next === 'workspace-session') {
            onChange(next)
          }
        }}
      >
        <SelectTrigger
          size="sm"
          className="w-full max-w-[360px]"
          aria-labelledby={labelId}
          aria-describedby={previewId}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          <SelectItem value="workspace">
            {t('settings.notifications.agentTitle.workspace', 'Project and workspace')}
          </SelectItem>
          <SelectItem value="session">
            {t('settings.notifications.agentTitle.session', 'Session title')}
          </SelectItem>
          <SelectItem value="workspace-session">
            {t('settings.notifications.agentTitle.both', 'Project, workspace and session title')}
          </SelectItem>
        </SelectContent>
      </Select>
      <p id={previewId} aria-live="polite" className="text-xs text-muted-foreground wrap-anywhere">
        {preview}
      </p>
    </SearchableSetting>
  )
}
