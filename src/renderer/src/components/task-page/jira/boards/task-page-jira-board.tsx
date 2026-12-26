import React, { useMemo, useState } from 'react'
import { ArrowRight, ExternalLink, MoveRight } from 'lucide-react'

import { IconTaskStartSplit } from '@/components/bots/send-to-bot/IconTaskStartSplit'
import { SendToBotMenuItem } from '@/components/bots/send-to-bot/TaskStartSplit'
import { jiraSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  readJiraBoardIssueDragData,
  writeJiraBoardIssueDragData
} from '@/lib/work-items/jira/jira-board-drag-payload'
import type { JiraBoardIssueDragRef } from '@/lib/work-items/jira/jira-board-drag-payload'
import type { JiraIssue, JiraProjectStatusOrder } from '../../../../../../shared/jira/jira-types'
import { avatarInitialFor } from '../../../../../../shared/text/avatar-initial'
import {
  buildJiraBoardSections,
  type TaskPageJiraBoardSection
} from './task-page-jira-board-sections'
import { useJiraBoardColumnOrder } from './use-jira-board-column-order'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function jiraBoardIssueRefKey(issue: Pick<JiraIssue, 'key' | 'siteId'>): string {
  return `${issue.siteId ?? 'site'}:${issue.key}`
}

function matchesDragRef(issue: JiraIssue, ref: JiraBoardIssueDragRef): boolean {
  if (issue.key !== ref.key) {
    return false
  }
  return !ref.siteId || !issue.siteId || ref.siteId === issue.siteId
}

type TaskPageJiraBoardProps = {
  /** Identifies the board whose saved lane order applies. */
  columnOrderScopeKey: string
  formatUpdatedAt: (updatedAt: string) => string
  getStatusTone?: (categoryKey: string) => string
  issues: JiraIssue[]
  onMoveIssue: (issue: JiraIssue, section: TaskPageJiraBoardSection) => Promise<void>
  onOpenIssue: (issue: JiraIssue) => void
  onStartWorkspace: (issue: JiraIssue) => void
  selectedIssue: JiraIssue | null
  showSiteContext: boolean
  statusDirection?: 'asc' | 'desc'
  statusOrder: JiraProjectStatusOrder | null
  updatingIssueKeys: ReadonlySet<string>
}

function isSelectedIssue(issue: JiraIssue, selectedIssue: JiraIssue | null): boolean {
  if (!selectedIssue || issue.key !== selectedIssue.key) {
    return false
  }
  return !selectedIssue.siteId || !issue.siteId || selectedIssue.siteId === issue.siteId
}

export function TaskPageJiraBoard({
  columnOrderScopeKey,
  formatUpdatedAt,
  issues,
  onMoveIssue,
  onOpenIssue,
  onStartWorkspace,
  selectedIssue,
  showSiteContext,
  statusDirection = 'asc',
  statusOrder,
  updatingIssueKeys
}: TaskPageJiraBoardProps): React.JSX.Element | null {
  const t = useTranslate()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const [draggingIssueRefKey, setDraggingIssueRefKey] = useState<string | null>(null)
  const [dragOverSectionKey, setDragOverSectionKey] = useState<string | null>(null)
  const boardSections = useMemo(
    () => buildJiraBoardSections(issues, statusOrder, statusDirection),
    [issues, statusDirection, statusOrder]
  )
  const {
    sections,
    draggingColumnKey,
    dragOverColumnKey,
    onColumnDragStart,
    onColumnDragEnd,
    onColumnDragOver,
    onColumnDrop,
    moveColumnBy,
    registerColumnHeader
  } = useJiraBoardColumnOrder(boardSections, columnOrderScopeKey)

  const handleCardDragStart = (issue: JiraIssue, event: React.DragEvent<HTMLDivElement>): void => {
    if (updatingIssueKeys.has(jiraBoardIssueRefKey(issue))) {
      event.preventDefault()
      return
    }
    if (
      !writeJiraBoardIssueDragData(event.dataTransfer, { key: issue.key, siteId: issue.siteId })
    ) {
      event.preventDefault()
      return
    }
    setDraggingIssueRefKey(jiraBoardIssueRefKey(issue))
  }

  const handleSectionDragOver = (
    section: TaskPageJiraBoardSection,
    event: React.DragEvent<HTMLElement>
  ): void => {
    if (onColumnDragOver(section.key, event) || !draggingIssueRefKey) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDragOverSectionKey(section.key)
  }

  const handleSectionDrop = (
    section: TaskPageJiraBoardSection,
    event: React.DragEvent<HTMLElement>
  ): void => {
    if (onColumnDrop(section.key, event)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setDragOverSectionKey(null)

    const payload = readJiraBoardIssueDragData(event.dataTransfer)
    const issue =
      payload.status === 'issue'
        ? issues.find(
            (item) =>
              jiraBoardIssueRefKey(item) === draggingIssueRefKey &&
              matchesDragRef(item, payload.ref)
          )
        : payload.status === 'hidden'
          ? issues.find((item) => jiraBoardIssueRefKey(item) === draggingIssueRefKey)
          : undefined
    if (
      !issue ||
      updatingIssueKeys.has(jiraBoardIssueRefKey(issue)) ||
      section.issues.some((item) => jiraBoardIssueRefKey(item) === jiraBoardIssueRefKey(issue))
    ) {
      return
    }
    void onMoveIssue(issue, section)
  }

  // With no lanes the min height would only add a blank block under the empty state.
  if (sections.length === 0) {
    return null
  }

  return (
    <div className="flex min-h-40 min-w-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden p-3 scrollbar-sleek scrollbar-sleek-persistent">
      {sections.map((section) => {
        return (
          <section
            key={section.key}
            onDragOver={(event) => handleSectionDragOver(section, event)}
            onDrop={(event) => handleSectionDrop(section, event)}
            className={cn(
              'flex w-72 shrink-0 flex-col rounded-md border border-border/50 bg-muted/20 transition-[border-color,box-shadow]',
              (dragOverSectionKey === section.key || dragOverColumnKey === section.key) &&
                'border-ring/70 ring-1 ring-ring/70',
              draggingColumnKey === section.key && 'opacity-50'
            )}
          >
            <div
              ref={(node) => registerColumnHeader(section.key, node)}
              role="button"
              tabIndex={0}
              draggable
              aria-label={t('jira.board.reorderColumn', 'Reorder {{column}}', {
                column: section.label
              })}
              // aria-label hides the header text, so restate the count and the keyboard move.
              aria-description={t(
                'jira.board.reorderColumnHint',
                'Issues in this lane: {{count}}. Use the Left and Right arrow keys to move it.',
                { count: section.issues.length }
              )}
              onDragStart={(event) => onColumnDragStart(section.key, event)}
              onDragEnd={onColumnDragEnd}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                  return
                }
                event.preventDefault()
                moveColumnBy(section.key, event.key === 'ArrowLeft' ? -1 : 1)
              }}
              className="flex h-9 flex-none cursor-grab items-center justify-between border-b border-border/50 px-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring active:cursor-grabbing"
            >
              <Badge variant="secondary">
                <span className="truncate">{section.label || '—'}</span>
              </Badge>
              <span className="text-2xs text-muted-foreground">{section.issues.length}</span>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2 scrollbar-sleek">
              {section.issues.length === 0 ? (
                <div className="flex h-12 items-center justify-center rounded-md border border-dashed border-border/50 text-2xs text-muted-foreground">
                  {t('auto.components.TaskPage.jiraBoardEmptyColumn', 'No issues')}
                </div>
              ) : null}
              {section.issues.map((issue) => {
                const refKey = jiraBoardIssueRefKey(issue)
                const selected = isSelectedIssue(issue, selectedIssue)
                const dragging = draggingIssueRefKey === refKey
                const updating = updatingIssueKeys.has(refKey)
                const labels = issue.labels.slice(0, 2)
                const contextLabel =
                  showSiteContext && issue.siteName
                    ? `${issue.siteName} / ${issue.project.key}`
                    : issue.project.key
                return (
                  <div
                    key={refKey}
                    role="button"
                    tabIndex={0}
                    draggable={!updating}
                    aria-current={selected ? 'true' : undefined}
                    data-current={selected ? 'true' : undefined}
                    aria-disabled={updating ? 'true' : undefined}
                    onDragStart={(event) => handleCardDragStart(issue, event)}
                    onDragEnd={() => {
                      setDraggingIssueRefKey(null)
                      setDragOverSectionKey(null)
                    }}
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
                      'group/card cursor-pointer rounded-md border border-border/50 bg-background px-3 py-2 text-left transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                      !updating && 'cursor-grab active:cursor-grabbing',
                      selected && 'bg-accent',
                      dragging && 'opacity-50',
                      updating && 'cursor-wait opacity-70'
                    )}
                  >
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-1.5 font-mono text-2xs text-muted-foreground">
                          <span className="truncate">{issue.key}</span>
                          {issue.priority ? (
                            <span className="truncate font-sans text-3xs">
                              {issue.priority.name}
                            </span>
                          ) : null}
                        </div>
                        <h3 className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
                          {issue.title}
                        </h3>
                      </div>
                      {/* The arrow hangs into the space beside the title, so titles wrap as they did. */}
                      <div
                        className={cn(
                          'flex shrink-0 items-center gap-1 md:opacity-0 md:transition-opacity md:group-hover/card:opacity-100 md:group-focus-within/card:opacity-100',
                          hasReachableBot && '-ml-4 md:has-[[data-state=open]]:opacity-100'
                        )}
                      >
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              disabled={updating}
                              aria-label={t('jira.board.moveIssue', 'Move {{key}}', {
                                key: issue.key
                              })}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <MoveRight className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            {sections
                              .filter((target) => target.key !== section.key)
                              .map((target) => (
                                <DropdownMenuItem
                                  key={target.key}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    void onMoveIssue(issue, target)
                                  }}
                                >
                                  {target.label}
                                </DropdownMenuItem>
                              ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        <IconTaskStartSplit
                          menu={
                            hasReachableBot ? (
                              <SendToBotMenuItem target={jiraSendTarget(issue, 'board')} />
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
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              onClick={(event) => {
                                event.stopPropagation()
                                openAppHttpLink(issue.url, { event })
                              }}
                              aria-label={t(
                                'auto.components.TaskPage.4ac8ff2275',
                                'Open {{value0}} in Jira',
                                { value0: issue.key }
                              )}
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
                    {labels.length > 0 ? (
                      <div className="mt-1.5 flex min-w-0 items-center gap-1">
                        {labels.map((label) => (
                          <span
                            key={label}
                            className="max-w-[140px] truncate rounded-full border border-border/50 bg-muted/35 px-1.5 py-0.5 text-3xs text-muted-foreground"
                          >
                            {label}
                          </span>
                        ))}
                        {issue.labels.length > labels.length ? (
                          <span className="text-3xs text-muted-foreground">
                            +{issue.labels.length - labels.length}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2 text-2xs text-muted-foreground">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {issue.assignee?.avatarUrl ? (
                          <img
                            src={issue.assignee.avatarUrl}
                            alt={issue.assignee.displayName}
                            className="size-4 shrink-0 rounded-full"
                          />
                        ) : (
                          <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted/40 text-3xs">
                            {avatarInitialFor(issue.assignee?.displayName) ?? '-'}
                          </span>
                        )}
                        <span className="truncate">
                          {issue.assignee?.displayName ??
                            t('auto.components.TaskPage.42a9160321', 'Unassigned')}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="max-w-[120px] truncate text-3xs">{contextLabel}</span>
                        <span>{formatUpdatedAt(issue.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
