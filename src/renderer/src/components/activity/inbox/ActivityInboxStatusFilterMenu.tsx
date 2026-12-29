import React from 'react'
import { Check, ListFilter } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxStatusFilter } from './activity-inbox-filters'
import { ActivityInboxMenuTrigger } from './ActivityInboxMenuTrigger'

export function ActivityInboxStatusFilterMenu({
  statusFilter,
  statusLabels,
  onChange
}: {
  statusFilter: ActivityInboxStatusFilter
  statusLabels: Record<ActivityInboxStatusFilter, string>
  onChange: (filter: ActivityInboxStatusFilter) => void
}): React.JSX.Element {
  const t = useTranslate()
  const triggerLabel =
    statusFilter === 'all'
      ? t('activityInbox.filterByStatus', 'Filter by status')
      : t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
          status: statusLabels[statusFilter]
        })
  return (
    <DropdownMenu>
      <ActivityInboxMenuTrigger
        label={triggerLabel}
        active={statusFilter !== 'all'}
        icon={ListFilter}
        // Only a long translated label may truncate; Unreads going icon-only leaves room for the English ones.
        className={statusFilter === 'all' ? undefined : 'min-w-0 shrink'}
      >
        {/* A filter restored from last time names itself; the narrow sidebar keeps the icon only. */}
        {statusFilter === 'all' ? null : (
          <span className="min-w-0 truncate @max-[232px]:sr-only">
            {statusLabels[statusFilter]}
          </span>
        )}
      </ActivityInboxMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40">
        <StatusFilterItem
          label={t('activityInbox.statusAllFull', 'All statuses')}
          active={statusFilter === 'all'}
          onSelect={() => onChange('all')}
        />
        <StatusFilterItem
          label={statusLabels.attention}
          active={statusFilter === 'attention'}
          onSelect={() => onChange('attention')}
        />
        <StatusFilterItem
          label={statusLabels.done}
          active={statusFilter === 'done'}
          onSelect={() => onChange('done')}
        />
        <StatusFilterItem
          label={statusLabels.failed}
          active={statusFilter === 'failed'}
          onSelect={() => onChange('failed')}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function StatusFilterItem({
  label,
  active,
  onSelect
}: {
  label: string
  active: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <span>{label}</span>
      {active ? <Check className="ml-auto size-3.5 text-foreground" aria-hidden /> : null}
    </DropdownMenuItem>
  )
}
