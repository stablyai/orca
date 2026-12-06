import React from 'react'
import { ArrowRight, ExternalLink, FolderOpen } from 'lucide-react'

import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { formatRelativeTime } from '../../task-page-source-context'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type {
  LinearDisplayProperty,
  LinearGroupBy
} from '../../../../../../shared/linear/issue-view-resume-state'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { LinearDueDateBadge } from './linear-due-date-badge'
import {
  LinearInlineAssigneePicker,
  LinearInlinePriorityPicker,
  LinearInlineStatusPicker
} from './linear-inline-pickers'

export function LinearIssueRow({
  issue,
  selected,
  teamLabel,
  attachedWorkspace,
  attachedWorkspaceLabel,
  displayProperties,
  groupBy,
  gridStyle,
  sourceContext,
  onSelect,
  onOpenOrUse
}: {
  issue: LinearIssue
  selected: boolean
  teamLabel: string
  attachedWorkspace: boolean
  attachedWorkspaceLabel: string | null
  displayProperties: ReadonlySet<LinearDisplayProperty>
  groupBy: LinearGroupBy
  gridStyle: React.CSSProperties
  sourceContext?: TaskSourceContext | null
  onSelect: () => void
  onOpenOrUse: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const labels = issue.labels.slice(0, 3)

  return (
    <div
      role="button"
      tabIndex={0}
      data-linear-issue-id={issue.id}
      aria-current={selected ? 'true' : undefined}
      data-current={selected ? 'true' : undefined}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={cn(
        'group/row grid min-h-10 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rail-page-row-gutter py-1.5 text-left transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring lg:grid-cols-[var(--linear-grid-template)]',
        selected && 'bg-accent'
      )}
      style={gridStyle}
    >
      {/* Key + Inline Priority */}
      <div className="flex min-w-0 items-center gap-1.5 max-lg:!hidden">
        {displayProperties.has('priority') ? (
          <LinearInlinePriorityPicker issue={issue} sourceContext={sourceContext} />
        ) : null}
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          {issue.identifier}
        </span>
      </div>

      {/* Status icon + Title + Due Date */}
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          {groupBy === 'status' || displayProperties.has('state') ? (
            <LinearInlineStatusPicker
              issue={issue}
              sourceContext={sourceContext}
              className={displayProperties.has('state') ? 'lg:hidden' : undefined}
            />
          ) : null}
          <span className="shrink-0 font-mono text-2xs text-muted-foreground lg:hidden">
            {issue.identifier}
          </span>
          <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
            {issue.title}
          </h3>
          {issue.dueDate ? (
            <LinearDueDateBadge
              dueDate={issue.dueDate}
              stateType={issue.state.type}
              className="hidden sm:inline-flex"
            />
          ) : null}
          {attachedWorkspaceLabel ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onOpenOrUse()
              }}
              className="hidden max-w-[140px] shrink-0 cursor-pointer items-center gap-1 rounded border border-border/70 bg-muted/50 px-1.5 py-0.5 text-2xs font-medium text-foreground transition hover:bg-accent xl:inline-flex"
            >
              <FolderOpen className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </button>
          ) : null}
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-2 pl-7 lg:!hidden">
          {displayProperties.has('priority') ? (
            <LinearInlinePriorityPicker issue={issue} sourceContext={sourceContext} />
          ) : null}
          {displayProperties.has('assignee') ? (
            <LinearInlineAssigneePicker issue={issue} sourceContext={sourceContext} />
          ) : null}
          {displayProperties.has('team') ? (
            <span className="min-w-0 truncate text-2xs text-muted-foreground">{teamLabel}</span>
          ) : null}
          {attachedWorkspaceLabel ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
              <FolderOpen className="size-3 shrink-0" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </span>
          ) : null}
        </div>
      </div>

      {displayProperties.has('labels') ? (
        <div className="flex min-w-0 items-center gap-1 max-lg:!hidden">
          {labels.map((label) => (
            <span
              key={label}
              className="max-w-[140px] truncate rounded border border-border/60 bg-muted/35 px-1.5 py-0.5 text-2xs text-muted-foreground"
            >
              {label}
            </span>
          ))}
          {issue.labels.length > labels.length ? (
            <span className="text-2xs text-muted-foreground">
              +{issue.labels.length - labels.length}
            </span>
          ) : null}
        </div>
      ) : null}

      {displayProperties.has('team') ? (
        <div className="block min-w-0 text-xs text-muted-foreground max-lg:!hidden">
          <div className="truncate">{teamLabel}</div>
        </div>
      ) : null}

      {displayProperties.has('state') ? (
        <div className="flex min-w-0 max-lg:!hidden">
          <LinearInlineStatusPicker issue={issue} sourceContext={sourceContext} showLabel />
        </div>
      ) : null}

      {displayProperties.has('assignee') ? (
        <div className="flex min-w-0 justify-center max-lg:!hidden">
          <LinearInlineAssigneePicker issue={issue} sourceContext={sourceContext} />
        </div>
      ) : null}

      {displayProperties.has('updated') ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="block min-w-0 truncate text-xs text-muted-foreground max-lg:!hidden">
              {formatRelativeTime(issue.updatedAt)}
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {new Date(issue.updatedAt).toLocaleString(intlLocale)}
          </TooltipContent>
        </Tooltip>
      ) : null}

      <div className="flex shrink-0 items-center justify-end gap-1">
        <div
          className={cn(
            'transition-opacity',
            attachedWorkspace
              ? 'opacity-100'
              : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100'
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={attachedWorkspace ? 'default' : 'ghost'}
                size="icon-xs"
                data-contextual-tour-target="tasks-start-workspace"
                onClick={(event) => {
                  event.stopPropagation()
                  onOpenOrUse()
                }}
                aria-label={
                  attachedWorkspace
                    ? t(
                        'auto.components.TaskPage.linearOpenAttachedWorkspace',
                        'Open workspace attached to {{value0}}',
                        { value0: issue.identifier }
                      )
                    : t('auto.components.TaskPage.ff90d0abc7', 'Start workspace from {{value0}}', {
                        value0: issue.identifier
                      })
                }
              >
                {attachedWorkspace ? (
                  <FolderOpen className="size-3.5" />
                ) : (
                  <ArrowRight className="size-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {attachedWorkspace
                ? t('auto.components.TaskPage.606a85c774', 'Open')
                : t('auto.components.TaskPage.7d08e8be0f', 'Start')}
            </TooltipContent>
          </Tooltip>
        </div>
        <div className="opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={(event) => {
                  event.stopPropagation()
                  openAppHttpLink(issue.url, { event })
                }}
                aria-label={t('auto.components.TaskPage.246bd64aed', 'Open {{value0}} in Linear', {
                  value0: issue.identifier
                })}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('auto.components.LinearIssueWorkspace.openOnLinear', 'Open on Linear')}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}
