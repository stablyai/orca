import React, { useMemo, useState } from 'react'
import { ArrowRight, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react'

import { IconTaskStartSplit } from '@/components/bots/send-to-bot/IconTaskStartSplit'
import { SendToBotMenuItem } from '@/components/bots/send-to-bot/TaskStartSplit'
import { jiraSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import { JiraIssueRowCopyMenu } from './JiraIssueRowCopyMenu'
import { JiraLinkedWorkspaceAction } from './JiraLinkedWorkspaceAction'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  jiraListColumnVisibility,
  type JiraListColumn,
  type JiraListColumnId
} from './jira-list-columns'
import { JiraColumnFitProbe } from './jira-column-fit-probe'
import { JiraIssueCell, JiraPriorityText, unassignedLabel } from './task-page-jira-issue-cells'
import type { JiraIssue, JiraProjectStatusOrder } from '../../../../../../shared/jira/jira-types'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

type TaskPageJiraIssueSection = {
  key: string
  label: string
  issues: JiraIssue[]
}

type TaskPageJiraIssueListProps = {
  getIssueWorkspaces?: (issue: JiraIssue) => readonly Worktree[]
  onOpenWorkspace?: (workspace: Worktree) => void
  columns: readonly JiraListColumn[]
  getStatusTone: (categoryKey: string) => string
  issues: JiraIssue[]
  onOpenIssue: (issue: JiraIssue) => void
  onStartWorkspace: (issue: JiraIssue) => void
  selectedIssue: JiraIssue | null
  fitColumn?: JiraListColumnId
  onFitMeasured?: (width: number) => void
  showSiteContext: boolean
  statusDirection?: 'asc' | 'desc'
  statusOrder: JiraProjectStatusOrder | null
}

function statusColumnRanks(order: JiraProjectStatusOrder | null): Map<string, number> {
  const ranks = new Map<string, number>()
  for (const [columnIndex, statusIds] of (order?.statusIdsByColumn ?? []).entries()) {
    for (const statusId of statusIds) {
      if (!ranks.has(statusId)) {
        ranks.set(statusId, columnIndex)
      }
    }
  }
  return ranks
}

function sectionColumnRank(
  section: TaskPageJiraIssueSection,
  ranks: ReadonlyMap<string, number>
): number {
  let rank = Number.POSITIVE_INFINITY
  for (const issue of section.issues) {
    rank = Math.min(rank, ranks.get(issue.status.id) ?? Number.POSITIVE_INFINITY)
  }
  return rank
}

export function groupJiraIssuesByStatus(
  issues: readonly JiraIssue[],
  statusOrder: JiraProjectStatusOrder | null,
  statusDirection: 'asc' | 'desc' = 'asc'
): TaskPageJiraIssueSection[] {
  const sections = new Map<string, TaskPageJiraIssueSection>()
  for (const issue of issues) {
    const key = `status:${issue.status.name}`
    const section = sections.get(key)
    if (section) {
      section.issues.push(issue)
    } else {
      sections.set(key, { key, label: issue.status.name, issues: [issue] })
    }
  }

  const ranks = statusColumnRanks(statusOrder)
  const sectionRanks = new Map(
    [...sections.values()].map((section) => [section.key, sectionColumnRank(section, ranks)])
  )
  const sortedSections = [...sections.values()].sort((a, b) => {
    const rankA = sectionRanks.get(a.key) ?? Number.POSITIVE_INFINITY
    const rankB = sectionRanks.get(b.key) ?? Number.POSITIVE_INFINITY
    return rankA === rankB ? a.label.localeCompare(b.label) : rankA - rankB
  })
  return statusDirection === 'desc' ? sortedSections.toReversed() : sortedSections
}

function isSelectedIssue(issue: JiraIssue, selectedIssue: JiraIssue | null): boolean {
  if (!selectedIssue || issue.key !== selectedIssue.key) {
    return false
  }
  return !selectedIssue.siteId || !issue.siteId || selectedIssue.siteId === issue.siteId
}

function JiraIssueRow({
  getIssueWorkspaces,
  onOpenWorkspace,
  columns,
  getStatusTone,
  issue,
  onOpenIssue,
  onStartWorkspace,
  selected,
  showSiteContext,
  hasReachableBot
}: {
  getStatusTone: (categoryKey: string) => string
  issue: JiraIssue
  onOpenIssue: (issue: JiraIssue) => void
  onStartWorkspace: (issue: JiraIssue) => void
  selected: boolean
  showSiteContext: boolean
  hasReachableBot: boolean
  columns: readonly JiraListColumn[]
  getIssueWorkspaces?: (issue: JiraIssue) => readonly Worktree[]
  onOpenWorkspace?: (workspace: Worktree) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Shared by both copy menus, so a click beside the popover keeps what was typed.
  const [otherPrompt, setOtherPrompt] = useState('')
  const workspaces = getIssueWorkspaces?.(issue) ?? []
  const labels = issue.labels.slice(0, 3)
  const contextLabel =
    showSiteContext && issue.siteName
      ? `${issue.siteName} / ${issue.project.key}`
      : issue.project.key

  return (
    // Why: the row contains action buttons, so a native button wrapper would
    // create invalid nested buttons; role + keyboard handling preserves access.
    <JiraIssueRowCopyMenu
      issue={issue}
      otherPrompt={otherPrompt}
      onOtherPromptChange={setOtherPrompt}
    >
      <div
        role="button"
        tabIndex={0}
        aria-current={selected ? 'true' : undefined}
        data-current={selected ? 'true' : undefined}
        onClick={() => onOpenIssue(issue)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) {
            return
          }
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpenIssue(issue)
          }
        }}
        className={cn(
          'group/row grid min-h-12 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rail-page-row-gutter py-2 text-left transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @3xl:grid-cols-(--jira-cols-md) @3xl:min-w-(--jira-min-md) @5xl:grid-cols-(--jira-cols-lg) @5xl:min-w-(--jira-min-lg) @7xl:grid-cols-(--jira-cols-xl) @7xl:min-w-(--jira-min-xl)',
          selected && 'bg-accent'
        )}
      >
        <span className="block truncate font-mono text-[12px] text-muted-foreground @max-3xl:!hidden">
          {issue.key}
        </span>

        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground @3xl:hidden">
              {issue.key}
            </span>
            <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {issue.title}
            </h3>
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-1.5 @3xl:!hidden">
            <span
              className={cn(
                'inline-flex min-w-0 items-center rounded-full border px-1.5 py-0.5 text-[11px] font-medium',
                getStatusTone(issue.status.categoryKey)
              )}
            >
              <span className="truncate">{issue.status.name}</span>
            </span>
            <JiraPriorityText issue={issue} className="shrink-0 text-2xs" />
            <span className="min-w-0 truncate text-[11px] text-muted-foreground">
              {issue.assignee?.displayName ?? unassignedLabel(t)}
            </span>
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-1 @max-5xl:!hidden">
            <span className="max-w-[160px] truncate text-[10px] text-muted-foreground @7xl:!hidden">
              {contextLabel}
            </span>
            {labels.map((label) => (
              <span
                key={label}
                className="max-w-[140px] truncate rounded-full border border-border/50 bg-muted/35 px-1.5 py-0.5 text-[10px] text-muted-foreground"
              >
                {label}
              </span>
            ))}
            {issue.labels.length > labels.length ? (
              <span className="text-[10px] text-muted-foreground">
                +{issue.labels.length - labels.length}
              </span>
            ) : null}
          </div>
        </div>

        {columns
          .filter((column) => !column.locked)
          .map((column) => (
            <div
              key={column.id}
              className={cn('min-w-0 @max-3xl:!hidden', jiraListColumnVisibility(column.id))}
            >
              <JiraIssueCell column={column.id} issue={issue} getStatusTone={getStatusTone} />
            </div>
          ))}

        <div className="flex shrink-0 items-center justify-end gap-1">
          <JiraIssueRowCopyMenu
            issue={issue}
            otherPrompt={otherPrompt}
            onOtherPromptChange={setOtherPrompt}
          />
          {onOpenWorkspace && workspaces.length > 0 ? (
            <JiraLinkedWorkspaceAction
              issue={issue}
              workspaces={workspaces}
              onOpenWorkspace={onOpenWorkspace}
              onStartWorkspace={onStartWorkspace}
              hasReachableBot={hasReachableBot}
            />
          ) : (
            <IconTaskStartSplit
              menu={
                hasReachableBot ? (
                  <SendToBotMenuItem target={jiraSendTarget(issue, 'list')} />
                ) : null
              }
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={hasReachableBot ? 'ghost-on-accent' : 'ghost'}
                    size="icon-xs"
                    onClick={(event) => {
                      event.stopPropagation()
                      onStartWorkspace(issue)
                    }}
                    aria-label={t(
                      'auto.components.TaskPage.ff90d0abc7',
                      'Start workspace from {{value0}}',
                      { value0: issue.key }
                    )}
                  >
                    <ArrowRight className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {t('auto.components.TaskPage.9497f2787c', 'Start workspace')}
                </TooltipContent>
              </Tooltip>
            </IconTaskStartSplit>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={(event) => {
                  event.stopPropagation()
                  openAppHttpLink(issue.url, { event })
                }}
                aria-label={t('auto.components.TaskPage.4ac8ff2275', 'Open {{value0}} in Jira', {
                  value0: issue.key
                })}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('auto.components.TaskPage.eee68073b2', 'Open in Jira')}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </JiraIssueRowCopyMenu>
  )
}

export function TaskPageJiraIssueList({
  getIssueWorkspaces,
  onOpenWorkspace,
  columns,
  fitColumn,
  onFitMeasured,
  getStatusTone,
  issues,
  onOpenIssue,
  onStartWorkspace,
  selectedIssue,
  showSiteContext,
  statusDirection = 'asc',
  statusOrder
}: TaskPageJiraIssueListProps): React.JSX.Element {
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const sections = useMemo(
    () => groupJiraIssuesByStatus(issues, statusOrder, statusDirection),
    [issues, statusDirection, statusOrder]
  )

  return (
    <div className="divide-y divide-border/50 @3xl:min-w-(--jira-list-min)">
      {sections.map((section) => {
        const open = !collapsedGroups.has(section.key)
        return (
          <Collapsible
            key={section.key}
            open={open}
            onOpenChange={(nextOpen) => {
              setCollapsedGroups((current) => {
                const next = new Set(current)
                if (nextOpen) {
                  next.delete(section.key)
                } else {
                  next.add(section.key)
                }
                return next
              })
            }}
          >
            <div className="bg-muted/35">
              <CollapsibleTrigger type="button" variant="full-bleed-row" className="h-9">
                <span className="flex w-full min-w-0 items-center gap-2 rail-page-row-gutter">
                  <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                    {section.label}
                  </span>
                  <span className="shrink-0 text-2xs font-normal text-muted-foreground">
                    {section.issues.length}
                  </span>
                  {open ? (
                    <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                  )}
                </span>
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent className="divide-y divide-border/50 border-t border-border/50">
              {section.issues.map((issue) => (
                <JiraIssueRow
                  getIssueWorkspaces={getIssueWorkspaces}
                  onOpenWorkspace={onOpenWorkspace}
                  columns={columns}
                  key={`${issue.siteId ?? 'site'}:${issue.id || issue.key}`}
                  getStatusTone={getStatusTone}
                  issue={issue}
                  onOpenIssue={onOpenIssue}
                  onStartWorkspace={onStartWorkspace}
                  selected={isSelectedIssue(issue, selectedIssue)}
                  showSiteContext={showSiteContext}
                  hasReachableBot={hasReachableBot}
                />
              ))}
            </CollapsibleContent>
          </Collapsible>
        )
      })}
      {fitColumn && onFitMeasured ? (
        <JiraColumnFitProbe column={fitColumn} onMeasure={onFitMeasured}>
          {issues.map((issue) => (
            <JiraIssueRow
              key={`${issue.siteId ?? 'site'}:${issue.id || issue.key}`}
              columns={columns.filter((column) => column.id === fitColumn)}
              getStatusTone={getStatusTone}
              // The initial takes the same space as the picture, without requesting it.
              issue={
                issue.assignee
                  ? { ...issue, assignee: { ...issue.assignee, avatarUrl: undefined } }
                  : issue
              }
              onOpenIssue={onOpenIssue}
              onStartWorkspace={onStartWorkspace}
              selected={false}
              showSiteContext={showSiteContext}
              hasReachableBot={false}
            />
          ))}
        </JiraColumnFitProbe>
      ) : null}
    </div>
  )
}
