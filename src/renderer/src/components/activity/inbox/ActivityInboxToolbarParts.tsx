// Menu rows and the bulk bar's icon buttons for ActivityInboxToolbar.
import React from 'react'
import { ChevronDown, ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  normalizeActivityInboxSourceFilter,
  normalizeActivityInboxStatusFilter,
  type ActivityInboxSourceFilter,
  type ActivityInboxStatusFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'

export function PresetItem({
  label,
  count,
  disabled,
  onSelect
}: {
  label: string
  count?: number
  disabled?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem disabled={disabled ?? count === 0} onSelect={onSelect}>
      {label}
      {count === undefined ? null : (
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>
      )}
    </DropdownMenuItem>
  )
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

export function BulkIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why a span: a disabled button fires no pointer events, so its tooltip would never show. */}
        <span className="inline-flex">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
