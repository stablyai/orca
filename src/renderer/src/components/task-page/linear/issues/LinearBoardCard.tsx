import React from 'react'
import { ArrowRight, ExternalLink, FolderKanban, FolderOpen } from 'lucide-react'

import { cn } from '@/lib/class-names'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatRelativeTime } from '../../task-page-source-context'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearDisplayProperty } from '../../../../../../shared/linear/issue-view-resume-state'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { LinearDueDateBadge } from './linear-due-date-badge'
import {
  LinearInlineAssigneePicker,
  LinearInlinePriorityPicker,
  LinearInlineStatusPicker
} from './linear-inline-pickers'

export function LinearBoardCard({
  issue,
  selected,
  dragging,
  updating,
  draggable,
  teamLabel,
  attachedWorkspace,
  attachedWorkspaceLabel,
  displayProperties,
  groupedByStatus = false,
  sourceContext,
  onDragStart,
  onDragEnd,
  onOpenDetail,
  onOpenOrUse
}: {
  issue: LinearIssue
  selected: boolean
  dragging: boolean
  updating: boolean
  draggable: boolean
  teamLabel: string
  attachedWorkspace: boolean
  attachedWorkspaceLabel: string | null
  displayProperties: ReadonlySet<LinearDisplayProperty>
  groupedByStatus?: boolean
  sourceContext?: TaskSourceContext | null
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void
  onDragEnd: () => void
  onOpenDetail: () => void
  onOpenOrUse: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels = issue.labels.slice(0, 3)
  const showStatus = groupedByStatus || displayProperties.has('state')
  const showPriority = displayProperties.has('priority')
  const showDueDate = Boolean(issue.dueDate)
  const showProject = Boolean(issue.project?.name)
  const showEstimate = issue.estimate != null
  const showLabels = displayProperties.has('labels') && labels.length > 0
  const showTeam = displayProperties.has('team')
  const showUpdated = displayProperties.has('updated') && Boolean(issue.updatedAt)
  const hasMetaRow =
    showPriority ||
    showDueDate ||
    showProject ||
    showEstimate ||
    showLabels ||
    showTeam ||
    showUpdated ||
    Boolean(attachedWorkspaceLabel)

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={draggable}
      aria-current={selected ? 'true' : undefined}
      data-current={selected ? 'true' : undefined}
      aria-busy={updating ? 'true' : undefined}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpenDetail}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenDetail()
        }
      }}
      className={cn(
        'group/card relative cursor-pointer rounded-md border border-border bg-card p-2.5 text-left transition hover:border-foreground/20 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:bg-[color-mix(in_srgb,var(--foreground)_4.5%,var(--editor-surface))] dark:hover:bg-accent/40',
        draggable && 'cursor-grab active:cursor-grabbing',
        selected && 'border-ring/60 bg-accent dark:bg-accent',
        dragging && 'rotate-1 opacity-45',
        updating && 'cursor-wait opacity-70'
      )}
    >
      {/* Top row: Identifier + Hover Actions + Top-right Assignee Avatar */}
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="truncate font-mono text-2xs text-muted-foreground">
          {issue.identifier}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <div
            className={cn(
              'flex items-center gap-0.5 transition-opacity',
              attachedWorkspace
                ? 'opacity-100'
                : 'opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100'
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
                      : t(
                          'auto.components.TaskPage.ff90d0abc7',
                          'Start workspace from {{value0}}',
                          { value0: issue.identifier }
                        )
                  }
                >
                  {attachedWorkspace ? (
                    <FolderOpen className="size-3" />
                  ) : (
                    <ArrowRight className="size-3" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {attachedWorkspace
                  ? t('auto.components.TaskPage.606a85c774', 'Open')
                  : t('auto.components.TaskPage.7d08e8be0f', 'Start')}
              </TooltipContent>
            </Tooltip>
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
                  aria-label={t(
                    'auto.components.TaskPage.246bd64aed',
                    'Open {{value0}} in Linear',
                    { value0: issue.identifier }
                  )}
                >
                  <ExternalLink className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('auto.components.LinearIssueWorkspace.openOnLinear', 'Open on Linear')}
              </TooltipContent>
            </Tooltip>
          </div>
          {displayProperties.has('assignee') ? (
            <div
              className={cn(
                !issue.assignee &&
                  'opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100'
              )}
            >
              <LinearInlineAssigneePicker issue={issue} sourceContext={sourceContext} />
            </div>
          ) : null}
        </div>
      </div>

      {/* Title row: Clickable Status Icon + 2-line Clamped Title */}
      <div className="flex items-start gap-2">
        {showStatus ? (
          <LinearInlineStatusPicker
            issue={issue}
            sourceContext={sourceContext}
            disabled={updating}
            className="mt-0.5"
          />
        ) : null}
        <h4 className="min-w-0 flex-1 line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
          {issue.title}
        </h4>
      </div>

      {/* Meta row: Progressive disclosure (only populated fields) */}
      {hasMetaRow ? (
        <div className={cn('mt-2 flex flex-wrap items-center gap-1.5', showStatus && 'pl-7')}>
          {showPriority ? (
            <LinearInlinePriorityPicker issue={issue} sourceContext={sourceContext} />
          ) : null}
          {showDueDate ? (
            <LinearDueDateBadge dueDate={issue.dueDate} stateType={issue.state.type} />
          ) : null}
          {showProject && issue.project ? (
            <span className="inline-flex max-w-[140px] items-center gap-1 rounded border border-border px-1.5 py-0.5 text-2xs text-muted-foreground">
              <FolderKanban className="size-3 shrink-0 opacity-75" />
              <span className="truncate">{issue.project.name}</span>
            </span>
          ) : null}
          {showEstimate ? (
            <span className="rounded border border-border px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              {issue.estimate}
            </span>
          ) : null}
          {attachedWorkspaceLabel ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onOpenOrUse()
              }}
              className="inline-flex max-w-[150px] cursor-pointer items-center gap-1 rounded border border-border/70 bg-muted/50 px-1.5 py-0.5 text-2xs font-medium text-foreground transition hover:bg-accent"
            >
              <FolderOpen className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </button>
          ) : null}
          {showLabels
            ? labels.map((label) => (
                <span
                  key={label}
                  className="max-w-[130px] truncate rounded border border-border/60 bg-muted/35 px-1.5 py-0.5 text-2xs text-muted-foreground"
                >
                  {label}
                </span>
              ))
            : null}
          {showLabels && issue.labels.length > labels.length ? (
            <span className="text-2xs text-muted-foreground">
              +{issue.labels.length - labels.length}
            </span>
          ) : null}
          {showTeam ? (
            <span className="max-w-[130px] truncate text-2xs text-muted-foreground">
              {teamLabel}
            </span>
          ) : null}
          {showUpdated ? (
            <span className="text-2xs tabular-nums text-muted-foreground">
              {formatRelativeTime(issue.updatedAt)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
