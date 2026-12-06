import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus } from 'lucide-react'

import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { findLinearIssueWorkspaceAttachmentInIndex } from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import { LinearStatusIcon } from './linear-status-icon'
import { LinearColumnQuickAdd } from './LinearColumnQuickAdd'
import { LinearIssueRow } from './LinearIssueRow'
import { matchesLinearStagePreset, type LinearStagePreset } from './task-page-linear-issue-grouping'
import type { LinearIssueListRow } from './use-task-page-linear-list-presentation'

function filterListRowsByStagePreset(
  rows: readonly LinearIssueListRow[],
  preset: LinearStagePreset
): LinearIssueListRow[] {
  if (preset === 'all') {
    return [...rows]
  }
  const result: LinearIssueListRow[] = []
  let pendingSection: Extract<LinearIssueListRow, { type: 'section' }> | null = null
  let pendingIssues: Extract<LinearIssueListRow, { type: 'issue' }>[] = []

  const flush = (): void => {
    if (pendingSection) {
      if (pendingIssues.length > 0) {
        result.push({ ...pendingSection, count: pendingIssues.length }, ...pendingIssues)
      }
      pendingSection = null
      pendingIssues = []
    } else if (pendingIssues.length > 0) {
      result.push(...pendingIssues)
      pendingIssues = []
    }
  }

  for (const row of rows) {
    if (row.type === 'section') {
      flush()
      pendingSection = row
    } else if (matchesLinearStagePreset(row.issue.state.type, preset)) {
      pendingIssues.push(row)
    }
  }
  flush()
  return result
}

export function TaskPageLinearIssueTable({
  model,
  stagePreset = 'all'
}: {
  model: TaskPageComposerActionsModel
  stagePreset?: LinearStagePreset
}): React.JSX.Element | null {
  const t = useTranslate()
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(() => new Set())
  const [quickAdd, setQuickAdd] = useState<{ key: string; instanceId: number } | null>(null)
  const quickAddInstanceRef = useRef(0)
  const [focusedIssueId, setFocusedIssueId] = useState<string | null>(null)
  const listContainerRef = useRef<HTMLDivElement>(null)
  const {
    selectedLinearWorkspaceId,
    linearTaskSourceContext,
    selectedLinearIssueId,
    openLinearDetailPage,
    linearIssueAttachmentIndex,
    effectiveLinearDisplayProperties,
    linearIssueGridStyle,
    linearIssueListRows,
    linearGroupBy,
    handleOpenOrUseLinearItem,
    availableTeams,
    linearTeamSelection,
    selectedLinearProject,
    linearAttributeFilter,
    setLinearRefreshNonce,
    setNewLinearIssueOpen,
    setNewLinearIssueTitle,
    setNewLinearIssueBody,
    setNewLinearIssueTeamId,
    setNewLinearIssueProjectId
  } = model

  const defaultTeam =
    availableTeams.find((team) => team.id === selectedLinearProject?.teams?.[0]?.id) ??
    availableTeams.find((team) => linearTeamSelection.has(team.id)) ??
    availableTeams[0] ??
    null

  const openFullCreateModal = useCallback(() => {
    const issueDraft = useAppStore.getState().newLinearIssueDraft
    setNewLinearIssueTitle(issueDraft?.title ?? '')
    setNewLinearIssueBody(issueDraft?.body ?? '')
    const projectTeamId =
      selectedLinearProject?.teams?.[0]?.id ??
      availableTeams.find((team) => team.workspaceId === selectedLinearProject?.workspaceId)?.id
    setNewLinearIssueTeamId(projectTeamId ?? defaultTeam?.id ?? null)
    setNewLinearIssueProjectId(selectedLinearProject?.id ?? null)
    setNewLinearIssueOpen(true)
  }, [
    availableTeams,
    defaultTeam?.id,
    selectedLinearProject,
    setNewLinearIssueBody,
    setNewLinearIssueOpen,
    setNewLinearIssueProjectId,
    setNewLinearIssueTeamId,
    setNewLinearIssueTitle
  ])

  const visibleRows = useMemo(
    () => filterListRowsByStagePreset(linearIssueListRows, stagePreset),
    [linearIssueListRows, stagePreset]
  )

  const navigableIssues = useMemo(() => {
    const issues: Extract<LinearIssueListRow, { type: 'issue' }>['issue'][] = []
    let collapsed = false
    for (const row of visibleRows) {
      if (row.type === 'section') {
        collapsed = collapsedSections.has(row.key)
      } else if (!collapsed) {
        issues.push(row.issue)
      }
    }
    return issues
  }, [collapsedSections, visibleRows])

  useEffect(() => {
    const focusIssueRow = (issueId: string | null): void => {
      if (!issueId || !listContainerRef.current) {
        return
      }
      const el = listContainerRef.current.querySelector<HTMLElement>(
        `[data-linear-issue-id="${CSS.escape(issueId)}"]`
      )
      if (!el) {
        return
      }
      el.scrollIntoView({ block: 'nearest' })
      el.focus({ preventScroll: true })
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const target = event.target instanceof HTMLElement ? event.target : null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest(
            '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'
          ))
      ) {
        return
      }
      if (document.querySelector('[role="dialog"]')) {
        return
      }
      if (event.key === 'c' && availableTeams.length > 0) {
        event.preventDefault()
        openFullCreateModal()
        return
      }
      if (navigableIssues.length === 0) {
        return
      }
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault()
        setFocusedIssueId((current) => {
          const idx = navigableIssues.findIndex((item) => item.id === current)
          const nextIdx = idx === -1 ? 0 : Math.min(idx + 1, navigableIssues.length - 1)
          const nextId = navigableIssues[nextIdx]?.id ?? null
          focusIssueRow(nextId)
          return nextId
        })
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault()
        setFocusedIssueId((current) => {
          const idx = navigableIssues.findIndex((item) => item.id === current)
          const nextIdx = idx <= 0 ? 0 : idx - 1
          const nextId = navigableIssues[nextIdx]?.id ?? null
          focusIssueRow(nextId)
          return nextId
        })
      } else if (event.key === 'Enter' && focusedIssueId) {
        if (target?.closest('button, a')) {
          return
        }
        const active = navigableIssues.find((item) => item.id === focusedIssueId)
        if (active) {
          event.preventDefault()
          openLinearDetailPage(active)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    availableTeams.length,
    focusedIssueId,
    navigableIssues,
    openFullCreateModal,
    openLinearDetailPage
  ])

  const inheritedAssigneeId =
    linearAttributeFilter.assignee?.kind === 'user' ? linearAttributeFilter.assignee.id : null
  const inheritedPriority =
    linearAttributeFilter.priorities.length === 1 ? linearAttributeFilter.priorities[0] : undefined

  let sectionCollapsed = false
  return (
    <div
      ref={listContainerRef}
      className={cn('divide-y divide-border/50', LIST_TABLE_SPAN_TRACKS_CLASS)}
    >
      {visibleRows.map((row) => {
        if (row.type === 'section') {
          const collapsed = collapsedSections.has(row.key)
          sectionCollapsed = collapsed
          const activeQuickAdd = quickAdd?.key === row.key ? quickAdd : null
          const isQuickAddOpen = activeQuickAdd !== null && defaultTeam !== null
          const rowTeam =
            availableTeams.find((team) => team.id === row.teamId) ??
            (row.stateTeamIds &&
            row.stateTeamIds.length > 0 &&
            defaultTeam &&
            !row.stateTeamIds.includes(defaultTeam.id)
              ? availableTeams.find((team) => row.stateTeamIds?.includes(team.id))
              : undefined) ??
            defaultTeam
          return (
            <React.Fragment key={row.key}>
              <div className="group/section flex h-9 w-full items-center justify-between gap-2 bg-muted/30 rail-page-row-gutter">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() => {
                    setCollapsedSections((current) => {
                      const next = new Set(current)
                      if (!next.delete(row.key)) {
                        next.add(row.key)
                      }
                      return next
                    })
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 text-left text-[13px] font-medium text-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <ChevronDown
                    className={cn(
                      'size-3.5 shrink-0 text-muted-foreground transition-transform',
                      collapsed && '-rotate-90'
                    )}
                  />
                  {row.state ? (
                    <LinearStatusIcon type={row.state.type} color={row.state.color} />
                  ) : row.priority !== undefined ? (
                    <LinearPriorityIcon priority={row.priority} className="size-3.5" />
                  ) : null}
                  <span className="min-w-0 truncate">{row.label}</span>
                  <span className="shrink-0 text-xs font-normal text-muted-foreground">
                    {row.count}
                  </span>
                </button>
                {availableTeams.length > 0 ? (
                  <div className="opacity-60 transition-opacity hover:opacity-100 group-hover/section:opacity-100">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-xs"
                          onClick={(event) => {
                            event.stopPropagation()
                            if (event.shiftKey || !defaultTeam) {
                              openFullCreateModal()
                              return
                            }
                            if (collapsed) {
                              setCollapsedSections((current) => {
                                const next = new Set(current)
                                next.delete(row.key)
                                return next
                              })
                            }
                            quickAddInstanceRef.current += 1
                            setQuickAdd({
                              key: row.key,
                              instanceId: quickAddInstanceRef.current
                            })
                          }}
                          aria-label={t(
                            'auto.components.TaskPage.linearAddIssueToSection',
                            'Add issue to {{value0}}',
                            { value0: row.label }
                          )}
                        >
                          <Plus className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {t(
                          'auto.components.TaskPage.linearQuickAddTooltip',
                          'Add issue (hold Shift for full form)'
                        )}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                ) : null}
              </div>
              {isQuickAddOpen && rowTeam && activeQuickAdd ? (
                <div className="rail-page-row-gutter py-2">
                  <LinearColumnQuickAdd
                    key={activeQuickAdd.instanceId}
                    teamId={rowTeam.id}
                    workspaceId={rowTeam.workspaceId}
                    stateId={row.stateId}
                    targetStateName={row.state?.name}
                    priority={row.priority !== undefined ? row.priority : inheritedPriority}
                    assigneeId={row.assigneeId ?? inheritedAssigneeId}
                    projectId={selectedLinearProject?.id ?? null}
                    sourceContext={linearTaskSourceContext}
                    onCreated={() => {
                      const submittedId = activeQuickAdd.instanceId
                      setQuickAdd((current) =>
                        current?.instanceId === submittedId ? null : current
                      )
                      setLinearRefreshNonce((n) => n + 1)
                    }}
                    onCancel={() => {
                      const canceledId = activeQuickAdd.instanceId
                      setQuickAdd((current) =>
                        current?.instanceId === canceledId ? null : current
                      )
                    }}
                  />
                </div>
              ) : null}
            </React.Fragment>
          )
        }
        if (sectionCollapsed) {
          return null
        }
        const issue = row.issue
        const attachedWorkspace = findLinearIssueWorkspaceAttachmentInIndex(
          linearIssueAttachmentIndex,
          issue
        )
        const teamLabel =
          selectedLinearWorkspaceId === 'all' && issue.workspaceName
            ? `${issue.workspaceName} / ${issue.team.name}`
            : issue.team.name

        return (
          <LinearIssueRow
            key={issue.id}
            issue={issue}
            selected={issue.id === selectedLinearIssueId || issue.id === focusedIssueId}
            teamLabel={teamLabel}
            attachedWorkspace={attachedWorkspace !== null}
            attachedWorkspaceLabel={
              attachedWorkspace ? getWorktreeAttachmentLabel(attachedWorkspace) : null
            }
            displayProperties={effectiveLinearDisplayProperties}
            groupBy={linearGroupBy}
            gridStyle={linearIssueGridStyle}
            sourceContext={linearTaskSourceContext}
            onSelect={() => {
              setFocusedIssueId(issue.id)
              openLinearDetailPage(issue)
            }}
            onOpenOrUse={() => handleOpenOrUseLinearItem(issue)}
          />
        )
      })}
    </div>
  )
}
