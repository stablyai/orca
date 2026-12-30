import React from 'react'
import { Check, ChevronDown, ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  ActivityScopeFilterMenuItems,
  useActivityScopeFilterCount
} from '../thread-list/activity-scope-filter-controls'
import type { ActivityInboxStatusFilter } from './activity-inbox-filters'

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
  const scopeFilterCount = useActivityScopeFilterCount()
  const filtered = statusFilter !== 'all' || scopeFilterCount > 0
  const triggerLabel =
    statusFilter === 'all'
      ? t('activityInbox.filters', 'Filters')
      : t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
          status: statusLabels[statusFilter]
        })
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={filtered ? 'default' : 'outline'}
              size="xs"
              // Only a long translated label may truncate; Unreads going icon-only leaves room for the English ones.
              className={statusFilter === 'all' ? undefined : 'min-w-0 shrink'}
              aria-label={triggerLabel}
            >
              <ListFilter className="size-3" />
              {/* A filter restored from last time names itself; the narrow sidebar keeps the icon only. */}
              {statusFilter === 'all' ? null : (
                <span className="min-w-0 truncate @max-[232px]:sr-only">
                  {statusLabels[statusFilter]}
                </span>
              )}
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {triggerLabel}
        </TooltipContent>
      </Tooltip>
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
        <DropdownMenuSeparator />
        <ActivityScopeFilterMenuItems />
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
