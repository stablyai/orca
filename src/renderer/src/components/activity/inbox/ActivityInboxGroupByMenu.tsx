// The toolbar's "Group by" choice, saved and shared by every window that shows Activity.
import React from 'react'
import { ChevronDown, Layers } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  ACTIVITY_INBOX_GROUP_BY_VALUES,
  normalizeActivityInboxGroupBy,
  type ActivityInboxGroupBy
} from '#shared/agent-status/presentation/agents-view-thread-filters'

export function ActivityInboxGroupByMenu(): React.JSX.Element {
  const t = useTranslate()
  const groupBy = useAppStoreKey('activityInboxGroupBy')
  const labels: Record<ActivityInboxGroupBy, string> = {
    none: t('activityInbox.groupByNone', 'None'),
    project: t('activityInbox.groupByProject', 'Project'),
    session: t('activityInbox.groupBySession', 'Session'),
    day: t('activityInbox.groupByDay', 'Day')
  }
  const triggerLabel =
    groupBy === 'none'
      ? t('activityInbox.groupBy', 'Group by')
      : t('activityInbox.groupByActive', 'Group by: {{group}}', { group: labels[groupBy] })
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={groupBy === 'none' ? 'outline' : 'default'}
              size="xs"
              className="shrink-0"
              aria-label={triggerLabel}
            >
              <Layers className="size-3" />
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {triggerLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="min-w-40">
        <DropdownMenuLabel>{t('activityInbox.groupBy', 'Group by')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={groupBy}
          onValueChange={(value) =>
            appStoreActions.setActivityInboxGroupBy(normalizeActivityInboxGroupBy(value))
          }
        >
          {ACTIVITY_INBOX_GROUP_BY_VALUES.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {labels[value]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
