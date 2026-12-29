import React from 'react'
import { Layers } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  ACTIVITY_INBOX_GROUP_BY_VALUES,
  normalizeActivityInboxGroupBy,
  type ActivityInboxGroupBy
} from '#shared/agent-status/presentation/agents-view-thread-filters'
import { ActivityInboxMenuTrigger } from './ActivityInboxMenuTrigger'

export function ActivityInboxGroupByMenu({
  groupBy,
  onChange
}: {
  groupBy: ActivityInboxGroupBy
  onChange: (groupBy: ActivityInboxGroupBy) => void
}): React.JSX.Element {
  const t = useTranslate()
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
      <ActivityInboxMenuTrigger
        label={triggerLabel}
        active={groupBy !== 'none'}
        icon={Layers}
        className="shrink-0"
      />
      <DropdownMenuContent align="start" className="min-w-40">
        <DropdownMenuLabel>{t('activityInbox.groupBy', 'Group by')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={groupBy}
          onValueChange={(value) => onChange(normalizeActivityInboxGroupBy(value))}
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
