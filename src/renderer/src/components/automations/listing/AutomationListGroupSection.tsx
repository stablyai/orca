import React, { useId } from 'react'
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AutomationProjectListGroup } from './automation-list-groups'
import type { useAutomationProjectGroupFolds } from './use-automation-project-group-folds'

export type AutomationGroupActions = Pick<
  ReturnType<typeof useAutomationProjectGroupFolds>,
  'expandAll' | 'collapseAll'
>

export function AutomationGroupButtons({
  expandAll,
  collapseAll
}: AutomationGroupActions): React.JSX.Element {
  const t = useTranslate()
  const actions = [
    {
      label: t('auto.components.automations.listGroups.expandAll', 'Expand all projects'),
      icon: ChevronsUpDown,
      onClick: expandAll
    },
    {
      label: t('auto.components.automations.listGroups.collapseAll', 'Collapse all projects'),
      icon: ChevronsDownUp,
      onClick: collapseAll
    }
  ]
  return (
    <>
      {actions.map(({ label, icon: Icon, onClick }) => (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              onClick={onClick}
            >
              <Icon />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
      ))}
    </>
  )
}

export function AutomationListGroupSection<T>({
  group,
  isFirst,
  collapsed,
  onToggle,
  renderItem,
  collapsedContent,
  sidebar = false
}: {
  group: AutomationProjectListGroup<T>
  isFirst?: boolean
  collapsed: boolean
  onToggle: () => void
  renderItem: (item: T) => React.ReactNode
  collapsedContent?: React.ReactNode
  sidebar?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const label = group.id
    ? (group.label ?? group.id)
    : t('auto.components.automations.listGroups.ungrouped', 'Ungrouped')
  const Chevron = collapsed ? ChevronRight : ChevronDown
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={sidebar || isFirst ? undefined : 'border-t border-border/50'}
    >
      <Button
        type="button"
        variant="ghost-inset"
        size="sm"
        aria-expanded={!collapsed}
        aria-controls={!collapsed ? `${labelId}-rows` : undefined}
        onClick={onToggle}
        className={cn(
          'w-full justify-start gap-1 text-xs font-semibold text-muted-foreground',
          sidebar ? 'h-7 px-2' : 'sticky left-0 h-8 rounded-none px-(--rail-page-gutter)'
        )}
      >
        <Chevron className="size-3.5" />
        <span id={labelId} className="truncate">
          {label}
        </span>
        <span className="shrink-0 font-normal tabular-nums">
          <span aria-hidden="true">· </span>
          {group.items.length}
        </span>
      </Button>
      {!collapsed ? (
        <div id={`${labelId}-rows`} className={sidebar ? undefined : 'divide-y divide-border/50'}>
          {group.items.map(renderItem)}
        </div>
      ) : collapsedContent ? (
        <div id={`${labelId}-collapsed`} className={sidebar ? undefined : 'divide-y divide-border/50'}>
          {collapsedContent}
        </div>
      ) : null}
    </div>
  )
}
