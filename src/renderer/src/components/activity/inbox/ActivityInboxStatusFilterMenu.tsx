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
import type { ActivityInboxStatusFilter } from './activity-inbox-filters'

export function ActivityInboxStatusFilterMenu({
  statusFilter,
  statusLabels,
  onChange,
  showAllChats = false,
  onShowAllChatsChange
}: {
  statusFilter: ActivityInboxStatusFilter
  statusLabels: Record<ActivityInboxStatusFilter, string>
  onChange: (filter: ActivityInboxStatusFilter) => void
  showAllChats?: boolean
  onShowAllChatsChange?: (on: boolean) => void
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
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={statusFilter === 'all' ? 'outline' : 'default'}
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
        {onShowAllChatsChange ? (
          <>
            <DropdownMenuSeparator />
            <StatusFilterItem
              label={t('activityInbox.showAllChats', 'Show all chats')}
              active={showAllChats}
              toggle
              onSelect={() => onShowAllChatsChange(!showAllChats)}
            />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function StatusFilterItem({
  label,
  active,
  toggle = false,
  onSelect
}: {
  label: string
  active: boolean
  /** An on/off option rather than one choice of several. */
  toggle?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      {...(toggle ? { role: 'menuitemcheckbox', 'aria-checked': active } : {})}
    >
      <span>{label}</span>
      {active ? <Check className="ml-auto size-3.5 text-foreground" aria-hidden /> : null}
    </DropdownMenuItem>
  )
}
