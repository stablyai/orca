import React from 'react'
import { ChevronDown, ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  normalizeActivityInboxSourceFilter,
  normalizeActivityInboxStatusFilter,
  type ActivityInboxSourceFilter,
  type ActivityInboxStatusFilter
} from '#shared/agent-status/presentation/agents-view-thread-filters'

export function useActivityInboxFilterSummary({
  sourceFilter,
  statusFilter,
  hasSourceFilterControl,
  hasStatusFilterControl
}: {
  sourceFilter: ActivityInboxSourceFilter
  statusFilter: ActivityInboxStatusFilter
  hasSourceFilterControl: boolean
  hasStatusFilterControl: boolean
}) {
  const t = useTranslate()
  const sourceLabels: Record<ActivityInboxSourceFilter, string> = {
    all: t('activityInbox.sourceAll', 'All'),
    bots: t('activityInbox.sourceBots', 'Bots'),
    agents: t('activityInbox.sourceAgents', 'Agents')
  }
  const statusLabels: Record<ActivityInboxStatusFilter, string> = {
    all: t('activityInbox.statusAll', 'All'),
    attention: t('activityInbox.statusAttention', 'Needs you'),
    done: t('activityInbox.statusDone', 'Done'),
    failed: t('activityInbox.statusFailed', 'Failed')
  }
  const hasFilterMenu = hasSourceFilterControl || hasStatusFilterControl
  const hasSourceFilter = hasSourceFilterControl && sourceFilter !== 'all'
  const hasStatusFilter = hasStatusFilterControl && statusFilter !== 'all'
  const activeFilterParts = [
    ...(hasSourceFilter ? [sourceLabels[sourceFilter]] : []),
    ...(hasStatusFilter ? [statusLabels[statusFilter]] : [])
  ]
  const activeFilterLabel = activeFilterParts.join(' · ')
  const filterLabelShown = activeFilterParts.length > 0
  const filterTriggerLabel = filterLabelShown
    ? hasSourceFilter
      ? t('activityInbox.filterActive', 'Filter: {{filter}}', {
          filter: activeFilterLabel
        })
      : t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
          status: statusLabels[statusFilter]
        })
    : hasSourceFilterControl
      ? t('activityInbox.filterActivity', 'Filter activity')
      : t('activityInbox.filterByStatus', 'Filter by status')

  return {
    sourceLabels,
    statusLabels,
    hasFilterMenu,
    activeFilterLabel,
    filterLabelShown,
    filterTriggerLabel
  }
}

export function ActivityInboxFilterMenu({
  sourceFilter,
  onSourceFilterChange,
  statusFilter,
  onStatusFilterChange,
  sourceLabels,
  statusLabels,
  activeFilterLabel,
  filterTriggerLabel,
  filterLabelShown,
  triggerRef
}: {
  sourceFilter: ActivityInboxSourceFilter
  onSourceFilterChange?: (filter: ActivityInboxSourceFilter) => void
  statusFilter: ActivityInboxStatusFilter
  onStatusFilterChange?: (filter: ActivityInboxStatusFilter) => void
  sourceLabels: Record<ActivityInboxSourceFilter, string>
  statusLabels: Record<ActivityInboxStatusFilter, string>
  activeFilterLabel: string
  filterTriggerLabel: string
  filterLabelShown: boolean
  triggerRef?: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const sourceSectionLabel = t('activityInbox.filterSectionSource', 'Source')
  const statusSectionLabel = t('activityInbox.filterSectionStatus', 'Status')
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant={filterLabelShown ? 'default' : 'outline'}
              size="xs"
              // Only a long combined or translated label may truncate; Unreads going icon-only leaves room for the English ones.
              className={filterLabelShown ? 'min-w-0 shrink' : undefined}
              aria-label={filterTriggerLabel}
            >
              <ListFilter className="size-3" />
              {/* A filter restored from last time names itself; the narrow sidebar keeps the icon only. */}
              {filterLabelShown ? (
                <span className="min-w-0 truncate @max-[232px]:sr-only">{activeFilterLabel}</span>
              ) : null}
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {filterTriggerLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="min-w-40">
        {onSourceFilterChange ? (
          <>
            <DropdownMenuLabel>{sourceSectionLabel}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              aria-label={sourceSectionLabel}
              value={sourceFilter}
              onValueChange={(value) =>
                onSourceFilterChange(normalizeActivityInboxSourceFilter(value))
              }
            >
              <DropdownMenuRadioItem value="all" indicator="check">
                {t('activityInbox.sourceAllFull', 'All sources')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="bots" indicator="check">
                {sourceLabels.bots}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="agents" indicator="check">
                {sourceLabels.agents}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </>
        ) : null}
        {onSourceFilterChange && onStatusFilterChange ? <DropdownMenuSeparator /> : null}
        {onStatusFilterChange ? (
          <>
            {onSourceFilterChange ? (
              <DropdownMenuLabel>{statusSectionLabel}</DropdownMenuLabel>
            ) : null}
            <DropdownMenuRadioGroup
              aria-label={statusSectionLabel}
              value={statusFilter}
              onValueChange={(value) =>
                onStatusFilterChange(normalizeActivityInboxStatusFilter(value))
              }
            >
              <DropdownMenuRadioItem value="all" indicator="check">
                {t('activityInbox.statusAllFull', 'All statuses')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="attention" indicator="check">
                {statusLabels.attention}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="done" indicator="check">
                {statusLabels.done}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="failed" indicator="check">
                {statusLabels.failed}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
