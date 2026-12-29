import type { TaskPageGroups } from '../../task-page-groups'
import { memo, useState } from 'react'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import { cn } from '@/lib/class-names'
import { findLinearIssueWorkspaceAttachmentInIndex } from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { IconTaskStartSplit } from '@/components/bots/send-to-bot/IconTaskStartSplit'
import { SendToBotMenuItem } from '@/components/bots/send-to-bot/TaskStartSplit'
import { linearSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { FolderOpen, ArrowRight, ExternalLink } from 'lucide-react'
import { LinearProjectCell } from './task-page-linear-project-cell'
import { LinearStateCell } from './task-page-linear-state-cell'
import { LinearIssueDueDate } from './linear-issue-due-date'
import { RelativeTimeLabel } from '@/components/relative-time-label'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export type TaskPageLinearIssueBoardColumnsGroups = Pick<
  TaskPageGroups,
  | 'accountScope'
  | 'sourceHosts'
  | 'linearDetail'
  | 'linearAttachments'
  | 'linearBoardDrag'
  | 'linearPresentation'
  | 'linearBoard'
  | 'composerActions'
>

export function TaskPageLinearIssueBoardColumns({
  groups
}: {
  groups: TaskPageLinearIssueBoardColumnsGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { linearTaskSourceContext } = groups.sourceHosts
  const { selectedLinearIssueId, openLinearDetailPage } = groups.linearDetail
  const { linearIssueAttachmentIndex } = groups.linearAttachments
  const {
    linearBoardDraggingIssueId,
    setLinearBoardDraggingIssueId,
    linearBoardDragOverKey,
    setLinearBoardDragOverKey,
    linearBoardUpdatingIssueIds
  } = groups.linearBoardDrag
  const { effectiveLinearDisplayProperties } = groups.linearPresentation
  const {
    linearBoardSections,
    linearStatusBoardEnabled,
    handleLinearBoardCardDragStart,
    handleLinearBoardDragOver,
    handleLinearBoardDrop
  } = groups.linearBoard
  const { handleOpenOrUseLinearItem } = groups.composerActions
  return (
    <div className="grid min-w-0 gap-3 p-3 md:grid-cols-2 xl:grid-cols-3">
      {linearBoardSections.map((section) => (
        <section
          key={section.key}
          onDragOver={(event) => handleLinearBoardDragOver(section, event)}
          onDrop={(event) => void handleLinearBoardDrop(section, event)}
          className={cn(
            'min-h-0 rounded-md border border-border/50 bg-muted/20 transition-[border-color,box-shadow]',
            linearBoardDragOverKey === section.key && 'border-ring/70 ring-1 ring-ring/70'
          )}
        >
          <div className="flex h-9 items-center justify-between border-b border-border/50 px-3">
            <span className="truncate text-xs font-medium text-foreground">{section.label}</span>
            <span className="text-[11px] text-muted-foreground">{section.issues.length}</span>
          </div>
          <div className="space-y-2 p-2">
            {section.issues.map((issue) => {
              const selected = issue.id === selectedLinearIssueId
              const dragging = linearBoardDraggingIssueId === issue.id
              const updating = linearBoardUpdatingIssueIds.has(issue.id)
              const teamLabel =
                selectedLinearWorkspaceId === 'all' && issue.workspaceName
                  ? `${issue.workspaceName} / ${issue.team.name}`
                  : issue.team.name
              const attachedWorkspace = findLinearIssueWorkspaceAttachmentInIndex(
                linearIssueAttachmentIndex,
                issue
              )
              const attachedWorkspaceLabel = attachedWorkspace
                ? getWorktreeAttachmentLabel(attachedWorkspace)
                : null
              return (
                <div
                  key={issue.id}
                  role="button"
                  tabIndex={0}
                  draggable={linearStatusBoardEnabled && !updating}
                  aria-current={selected ? 'true' : undefined}
                  data-current={selected ? 'true' : undefined}
                  aria-disabled={updating ? 'true' : undefined}
                  onDragStart={(event) => handleLinearBoardCardDragStart(issue, event)}
                  onDragEnd={() => {
                    setLinearBoardDraggingIssueId(null)
                    setLinearBoardDragOverKey(null)
                  }}
                  onClick={() => openLinearDetailPage(issue)}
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
                    'group/row cursor-pointer rounded-md border border-border/50 bg-background px-3 py-2 text-left transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    linearStatusBoardEnabled && !updating && 'cursor-grab active:cursor-grabbing',
                    selected && 'bg-accent',
                    dragging && 'opacity-50',
                    updating && 'cursor-wait opacity-70'
                  )}
                >
                  <LinearIssueCardContent
                    issue={issue}
                    t={t}
                    teamLabel={teamLabel}
                    attachedWorkspaceLabel={attachedWorkspaceLabel}
                    hasReachableBot={hasReachableBot}
                    linearTaskSourceContext={linearTaskSourceContext}
                    effectiveLinearDisplayProperties={effectiveLinearDisplayProperties}
                    handleOpenOrUseLinearItem={handleOpenOrUseLinearItem}
                  />
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

type LinearIssueCardContentProps = Pick<TaskPageGroups['sourceHosts'], 'linearTaskSourceContext'> &
  Pick<TaskPageGroups['linearPresentation'], 'effectiveLinearDisplayProperties'> &
  Pick<TaskPageGroups['composerActions'], 'handleOpenOrUseLinearItem'> & {
    issue: LinearIssue
    teamLabel: string
    attachedWorkspaceLabel: string | null
    hasReachableBot: boolean
    t: Translate
  }

const LinearIssueCardContent = memo(function LinearIssueCardContent({
  issue,
  t,
  teamLabel,
  attachedWorkspaceLabel,
  hasReachableBot,
  linearTaskSourceContext,
  effectiveLinearDisplayProperties,
  handleOpenOrUseLinearItem
}: LinearIssueCardContentProps) {
  const labels = issue.labels.slice(0, 2)
  const attached = attachedWorkspaceLabel !== null
  const [hintOpen, setHintOpen] = useState(false)
  const hasOpened = useLatchedOpen(hintOpen)
  return (
    <>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            {effectiveLinearDisplayProperties.has('priority') ? (
              <LinearPriorityIcon priority={issue.priority} className="size-3.5" />
            ) : null}
            <span className="truncate">{issue.identifier}</span>
          </div>
          <h3 className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
            {issue.title}
          </h3>
        </div>
        {/* The arrow hangs into the space beside the title, so titles wrap as they did. */}
        <div className={cn('flex shrink-0 items-center gap-1', hasReachableBot && '-ml-4')}>
          <IconTaskStartSplit
            solid={attached}
            menu={
              hasReachableBot ? (
                <SendToBotMenuItem target={linearSendTarget(issue, 'board')} />
              ) : null
            }
          >
            <Tooltip open={hintOpen} onOpenChange={setHintOpen}>
              <TooltipTrigger asChild>
                <Button
                  // Why: solid primary when a workspace is already linked so Open reads stronger than Start.
                  variant={attached ? 'default' : hasReachableBot ? 'ghost-on-accent' : 'ghost'}
                  size="icon-xs"
                  data-contextual-tour-target="tasks-start-workspace"
                  onClick={(event) => {
                    event.stopPropagation()
                    handleOpenOrUseLinearItem(issue)
                  }}
                  aria-label={
                    attached
                      ? t(
                          'auto.components.TaskPage.linearOpenAttachedWorkspace',
                          'Open workspace attached to {{value0}}',
                          {
                            value0: issue.identifier
                          }
                        )
                      : t(
                          'auto.components.TaskPage.ff90d0abc7',
                          'Start workspace from {{value0}}',
                          {
                            value0: issue.identifier
                          }
                        )
                  }
                >
                  {attached ? (
                    <FolderOpen className="size-3.5" />
                  ) : (
                    <ArrowRight className="size-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              {hasOpened ? (
                <TooltipContent side="bottom" sideOffset={6}>
                  {attached
                    ? t('auto.components.TaskPage.openAction', 'Open')
                    : t('auto.components.TaskPage.7d08e8be0f', 'Start')}
                </TooltipContent>
              ) : null}
            </Tooltip>
          </IconTaskStartSplit>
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
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        {effectiveLinearDisplayProperties.has('state') ? (
          <LinearStateCell
            issue={issue}
            className="px-1.5 py-0.5"
            sourceContext={linearTaskSourceContext}
          />
        ) : null}
        {effectiveLinearDisplayProperties.has('assignee') ? (
          <span>
            {issue.assignee?.displayName ?? t('auto.components.TaskPage.42a9160321', 'Unassigned')}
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
          <span className="truncate">{teamLabel}</span>
        ) : null}
        {issue.dueDate ? (
          <LinearIssueDueDate dueDate={issue.dueDate} stateType={issue.state.type} />
        ) : null}
        {effectiveLinearDisplayProperties.has('updated') ? (
          <span>
            <RelativeTimeLabel at={issue.updatedAt} />
          </span>
        ) : null}
        {attachedWorkspaceLabel ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            <FolderOpen className="size-3 shrink-0" />
            <span className="truncate">{attachedWorkspaceLabel}</span>
          </span>
        ) : null}
      </div>
      {effectiveLinearDisplayProperties.has('labels') && issue.labels.length > 0 ? (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1">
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
      ) : null}
    </>
  )
})
