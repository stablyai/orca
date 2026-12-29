import type { TaskPageGroups } from '../../task-page-groups'
import { memo, useMemo, useState } from 'react'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { ChevronDown, FolderOpen, ArrowRight, ExternalLink } from 'lucide-react'
import { findLinearIssueWorkspaceAttachmentInIndex } from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { LinearIssueDueDate } from './linear-issue-due-date'
import { LinearProjectCell } from './task-page-linear-project-cell'
import { LinearStateCell } from './task-page-linear-state-cell'
import { IconTaskStartSplit } from '@/components/bots/send-to-bot/IconTaskStartSplit'
import { SendToBotMenuItem } from '@/components/bots/send-to-bot/TaskStartSplit'
import { linearSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { RelativeTimeLabel } from '@/components/relative-time-label'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { avatarInitialFor } from '../../../../../../shared/text/avatar-initial'

export function TaskPageLinearIssueTable({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    | 'accountScope'
    | 'sourceHosts'
    | 'linearDetail'
    | 'linearAttachments'
    | 'linearPresentation'
    | 'composerActions'
  >
}): React.JSX.Element | null {
  const intlLocale = useIntlLocale()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(() => new Set())
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { linearTaskSourceContext } = groups.sourceHosts
  const { selectedLinearIssueId, openLinearDetailPage } = groups.linearDetail
  const { linearIssueAttachmentIndex } = groups.linearAttachments
  const { effectiveLinearDisplayProperties, linearIssueGridStyle, linearIssueListRows } =
    groups.linearPresentation
  const { handleOpenOrUseLinearItem } = groups.composerActions
  const rowGroups = useMemo(() => {
    const result: {
      key: string
      section: Extract<(typeof linearIssueListRows)[number], { type: 'section' }> | null
      issues: LinearIssue[]
    }[] = []
    for (const row of linearIssueListRows) {
      if (row.type === 'section') {
        result.push({ key: row.key, section: row, issues: [] })
      } else {
        let current = result.at(-1)
        if (!current) {
          current = { key: '__ungrouped__', section: null, issues: [] }
          result.push(current)
        }
        current.issues.push(row.issue)
      }
    }
    return result
  }, [linearIssueListRows])

  const renderIssueRow = (issue: LinearIssue): React.JSX.Element => {
    return (
      <LinearIssueRow
        key={issue.id}
        issue={issue}
        selected={issue.id === selectedLinearIssueId}
        showWorkspace={selectedLinearWorkspaceId === 'all'}
        attachedWorkspace={findLinearIssueWorkspaceAttachmentInIndex(
          linearIssueAttachmentIndex,
          issue
        )}
        intlLocale={intlLocale}
        hasReachableBot={hasReachableBot}
        linearTaskSourceContext={linearTaskSourceContext}
        effectiveLinearDisplayProperties={effectiveLinearDisplayProperties}
        linearIssueGridStyle={linearIssueGridStyle}
        openLinearDetailPage={openLinearDetailPage}
        handleOpenOrUseLinearItem={handleOpenOrUseLinearItem}
      />
    )
  }

  return (
    <div className={cn('divide-y divide-border/50', LIST_TABLE_SPAN_TRACKS_CLASS)}>
      {rowGroups.map((group) => {
        if (!group.section) {
          return group.issues.map(renderIssueRow)
        }
        const section = group.section
        const collapsed = collapsedSections.has(section.key)
        return (
          <div key={section.key}>
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={() => {
                setCollapsedSections((current) => {
                  const next = new Set(current)
                  if (!next.delete(section.key)) {
                    next.add(section.key)
                  }
                  return next
                })
              }}
              className="flex h-9 w-full cursor-pointer items-center justify-start gap-2 rounded-md bg-muted/35 rail-page-row-gutter py-2 text-left text-sm font-medium whitespace-nowrap transition-all hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-accent/50"
            >
              <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                {section.label}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{section.count}</span>
              <ChevronDown
                className={cn(
                  'size-3 shrink-0 text-muted-foreground transition-transform',
                  collapsed && '-rotate-90'
                )}
              />
            </button>
            <Collapse open={!collapsed}>
              <div className="divide-y divide-border/50 border-t border-border/50">
                {group.issues.map(renderIssueRow)}
              </div>
            </Collapse>
          </div>
        )
      })}
    </div>
  )
}

type IssueRowProps = Pick<TaskPageGroups['sourceHosts'], 'linearTaskSourceContext'> &
  Pick<
    TaskPageGroups['linearPresentation'],
    'effectiveLinearDisplayProperties' | 'linearIssueGridStyle'
  > &
  Pick<TaskPageGroups['linearDetail'], 'openLinearDetailPage'> &
  Pick<TaskPageGroups['composerActions'], 'handleOpenOrUseLinearItem'> & {
    issue: LinearIssue
    selected: boolean
    showWorkspace: boolean
    attachedWorkspace: Worktree | null
    intlLocale: string
    hasReachableBot: boolean
  }

const LinearIssueRow = memo(function LinearIssueRow({
  issue,
  selected,
  showWorkspace,
  attachedWorkspace,
  intlLocale,
  hasReachableBot,
  linearTaskSourceContext,
  effectiveLinearDisplayProperties,
  linearIssueGridStyle,
  openLinearDetailPage,
  handleOpenOrUseLinearItem
}: IssueRowProps) {
  const t = useTranslate()
  const labels = issue.labels.slice(0, 3)
  const teamLabel =
    showWorkspace && issue.workspaceName
      ? `${issue.workspaceName} / ${issue.team.name}`
      : issue.team.name
  const attachedWorkspaceLabel = attachedWorkspace
    ? getWorktreeAttachmentLabel(attachedWorkspace)
    : null
  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={selected ? 'true' : undefined}
      data-current={selected ? 'true' : undefined}
      onClick={() => {
        openLinearDetailPage(issue)
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          openLinearDetailPage(issue)
        }
      }}
      className={cn(
        'group/row grid min-h-12 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rail-page-row-gutter py-2 text-left transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring lg:grid-cols-[var(--linear-grid-template)]',
        selected && 'bg-accent'
      )}
      style={linearIssueGridStyle}
    >
      <div className="flex min-w-0 items-center gap-2 max-lg:!hidden">
        <span className="min-w-0 truncate font-mono text-[12px] text-muted-foreground">
          {issue.identifier}
        </span>
      </div>

      <div className="grid min-w-0 items-center gap-x-1.5 gap-y-1 max-lg:@max-md/rail-page:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-w-0 items-center gap-2 max-lg:@max-md/rail-page:contents">
          <div className="col-span-full flex min-w-0 items-center gap-2">
            {effectiveLinearDisplayProperties.has('priority') ? (
              <LinearPriorityIcon priority={issue.priority} />
            ) : null}
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground lg:hidden">
              {issue.identifier}
            </span>
            <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {issue.title}
            </h3>
          </div>
          <LinearIssueDueDate dueDate={issue.dueDate} stateType={issue.state.type} />
        </div>
        <div className="col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 lg:!hidden">
          {effectiveLinearDisplayProperties.has('state') ? (
            <LinearStateCell
              issue={issue}
              className="px-1.5 py-0.5"
              sourceContext={linearTaskSourceContext}
            />
          ) : null}
          {effectiveLinearDisplayProperties.has('assignee') ? (
            <span className="min-w-0 truncate text-[11px] text-muted-foreground">
              {issue.assignee?.displayName ??
                t('auto.components.TaskPage.42a9160321', 'Unassigned')}
            </span>
          ) : null}
          {effectiveLinearDisplayProperties.has('project') ? (
            <LinearProjectCell
              issue={issue}
              sourceContext={linearTaskSourceContext}
              className="text-2xs"
            />
          ) : null}
          {effectiveLinearDisplayProperties.has('team') ? (
            <span className="min-w-0 truncate text-[11px] text-muted-foreground">{teamLabel}</span>
          ) : null}
          {attachedWorkspaceLabel ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <FolderOpen className="size-3 shrink-0" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </span>
          ) : null}
        </div>
      </div>

      {effectiveLinearDisplayProperties.has('labels') ? (
        <div className="flex min-w-0 items-center gap-1 max-lg:!hidden">
          {labels.map((label) => (
            <span
              key={label}
              className="max-w-[150px] truncate rounded-full border border-border/50 bg-muted/35 px-1.5 py-0.5 text-[11px] text-muted-foreground"
            >
              {label}
            </span>
          ))}
          {issue.labels.length > labels.length ? (
            <span className="text-[11px] text-muted-foreground">
              +{issue.labels.length - labels.length}
            </span>
          ) : null}
        </div>
      ) : null}

      {effectiveLinearDisplayProperties.has('project') ? (
        <div className="flex min-w-0 max-lg:!hidden">
          <LinearProjectCell issue={issue} sourceContext={linearTaskSourceContext} />
        </div>
      ) : null}
      {effectiveLinearDisplayProperties.has('team') ? (
        <div className="block min-w-0 text-[12px] text-muted-foreground max-lg:!hidden">
          <div className="truncate">{teamLabel}</div>
        </div>
      ) : null}

      {effectiveLinearDisplayProperties.has('state') ? (
        <div className="flex min-w-0 max-lg:!hidden">
          <LinearStateCell
            issue={issue}
            className="max-w-full px-2 py-0.5"
            sourceContext={linearTaskSourceContext}
          />
        </div>
      ) : null}

      {effectiveLinearDisplayProperties.has('assignee') ? (
        <div className="flex min-w-0 justify-center max-lg:!hidden">
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted/40 text-[10px] text-muted-foreground"
                aria-label={
                  issue.assignee?.displayName ??
                  t('auto.components.TaskPage.42a9160321', 'Unassigned')
                }
              >
                {issue.assignee?.avatarUrl ? (
                  <img
                    src={issue.assignee.avatarUrl}
                    alt={issue.assignee.displayName}
                    className="size-5 rounded-full"
                  />
                ) : (
                  (avatarInitialFor(issue.assignee?.displayName) ?? '-')
                )}
              </div>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {issue.assignee?.displayName ??
                t('auto.components.TaskPage.42a9160321', 'Unassigned')}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : null}

      {effectiveLinearDisplayProperties.has('updated') ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="block min-w-0 truncate text-[12px] text-muted-foreground max-lg:!hidden">
              <RelativeTimeLabel at={issue.updatedAt} />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            <IssueUpdatedTime at={issue.updatedAt} locale={intlLocale} />
          </TooltipContent>
        </Tooltip>
      ) : null}

      <div className="flex shrink-0 items-center justify-end gap-1">
        <IconTaskStartSplit
          solid={attachedWorkspace !== null}
          menu={
            hasReachableBot ? <SendToBotMenuItem target={linearSendTarget(issue, 'list')} /> : null
          }
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                // Why: solid primary when a workspace is already linked so Open reads stronger than Start.
                variant={
                  attachedWorkspace ? 'default' : hasReachableBot ? 'ghost-on-accent' : 'ghost'
                }
                size="icon-xs"
                data-contextual-tour-target="tasks-start-workspace"
                onClick={(event) => {
                  event.stopPropagation()
                  handleOpenOrUseLinearItem(issue)
                }}
                className={attachedWorkspace ? 'shadow-xs' : undefined}
                aria-label={
                  attachedWorkspace
                    ? t(
                        'auto.components.TaskPage.linearOpenAttachedWorkspace',
                        'Open workspace attached to {{value0}}',
                        {
                          value0: issue.identifier
                        }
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
            <TooltipContent side="bottom" sideOffset={6}>
              {attachedWorkspace
                ? (attachedWorkspaceLabel ?? t('auto.components.TaskPage.openAction', 'Open'))
                : t('auto.components.TaskPage.7d08e8be0f', 'Start')}
            </TooltipContent>
          </Tooltip>
        </IconTaskStartSplit>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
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
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.TaskPage.6244a02f46', 'Open in Linear')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
})

function IssueUpdatedTime({ at, locale }: { at: string; locale: string }): string {
  return new Date(at).toLocaleString(locale)
}
