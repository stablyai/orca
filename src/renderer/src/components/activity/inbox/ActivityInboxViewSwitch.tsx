import React from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import {
  ACTIVITY_INBOX_VIEW_VALUES,
  type ActivityInboxView
} from '#shared/agent-status/presentation/agents-view-thread-filters'

/** Everything, what agents wrote for you, or the chats and requests Activity follows. */
export function ActivityInboxViewSwitch({
  view,
  onChange
}: {
  view: ActivityInboxView
  onChange: (view: ActivityInboxView) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<ActivityInboxView, string> = {
    all: t('activityInbox.viewAll', 'All'),
    messages: t('activityInbox.viewMessages', 'Messages'),
    notifications: t('activityInbox.viewNotifications', 'Notifications')
  }
  return (
    <div className="shrink-0 px-2 pt-0.5 pb-1.5">
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        aria-label={t('activityInbox.view', 'Show')}
        value={view}
        onValueChange={(value) => {
          const next = ACTIVITY_INBOX_VIEW_VALUES.find((candidate) => candidate === value)
          if (next) {
            onChange(next)
          }
        }}
      >
        {ACTIVITY_INBOX_VIEW_VALUES.map((value) => (
          <ToggleGroupItem key={value} value={value}>
            {labels[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}
