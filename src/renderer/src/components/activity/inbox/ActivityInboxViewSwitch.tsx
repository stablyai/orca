import React from 'react'
import { Archive } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import {
  ACTIVITY_INBOX_VIEW_VALUES,
  type ActivityInboxView
} from '#shared/agent-status/presentation/agents-view-thread-filters'

/** Everything, what agents wrote for you, or the chats and requests Activity follows. */
export function ActivityInboxViewSwitch({
  view,
  onChange,
  onOpenArchive
}: {
  view: ActivityInboxView
  onChange: (view: ActivityInboxView) => void
  /** Present under Messages, the only view with an archive. */
  onOpenArchive?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<ActivityInboxView, string> = {
    all: t('activityInbox.viewAll', 'All'),
    messages: t('activityInbox.viewMessages', 'Messages'),
    chats: t('activityInbox.viewNotifications', 'Notifications')
  }
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 px-2 pt-0.5 pb-1.5">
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
      {onOpenArchive ? (
        <Button variant="ghost-muted" size="xs" onClick={onOpenArchive}>
          <Archive />
          {t('activityInbox.archive', 'Archive')}
        </Button>
      ) : null}
    </div>
  )
}
