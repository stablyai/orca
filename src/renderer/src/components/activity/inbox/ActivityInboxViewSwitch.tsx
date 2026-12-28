import React from 'react'
import { CircleHelp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
  onShowGuide
}: {
  view: ActivityInboxView
  onChange: (view: ActivityInboxView) => void
  /** Brings back Orca's message about what Messages is for. */
  onShowGuide?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<ActivityInboxView, string> = {
    all: t('activityInbox.viewAll', 'All'),
    messages: t('activityInbox.viewMessages', 'Messages'),
    chats: t('activityInbox.viewNotifications', 'Notifications')
  }
  const about = t('activityInbox.guide.open', 'About messages')
  return (
    <div className="flex shrink-0 items-center justify-between gap-1 px-2 pt-0.5 pb-1.5">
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
      {onShowGuide ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={about}
              onClick={onShowGuide}
            >
              <CircleHelp className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {about}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}
