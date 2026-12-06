import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'

import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { cn } from '@/lib/class-names'
import { findLinearIssueWorkspaceAttachmentInIndex } from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { LinearStatusIcon } from './linear-status-icon'
import { LinearColumnQuickAdd } from './LinearColumnQuickAdd'
import { LinearBoardCard } from './LinearBoardCard'
import {
  matchesLinearStagePreset,
  type LinearGroupSection,
  type LinearStagePreset
} from './task-page-linear-issue-grouping'

export function TaskPageLinearIssueBoardColumns({
  model,
  stagePreset = 'all',
  showEmptyColumns = false
}: {
  model: TaskPageComposerActionsModel
  stagePreset?: LinearStagePreset
  showEmptyColumns?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    selectedLinearWorkspaceId,
    linearTaskSourceContext,
    selectedLinearIssueId,
    openLinearDetailPage,
    linearBoardDraggingIssueId,
    setLinearBoardDraggingIssueId,
    linearBoardDragOverKey,
    setLinearBoardDragOverKey,
    linearBoardUpdatingIssueIds,
    linearIssueAttachmentIndex,
    effectiveLinearDisplayProperties,
    linearBoardSections,
    linearStatusBoardEnabled,
    handleLinearBoardCardDragStart,
    handleLinearBoardDragOver,
    handleLinearBoardDrop,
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

  const [quickAdd, setQuickAdd] = useState<{ key: string; instanceId: number } | null>(null)
  const quickAddInstanceRef = useRef(0)
  const quickAddOpenerRef = useRef<HTMLButtonElement | null>(null)
  const headerAddButtonRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map())
  const [panning, setPanning] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const panStateRef = useRef<{ startX: number; scrollLeft: number } | null>(null)
  const panCleanupRef = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      panCleanupRef.current?.()
    },
    []
  )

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

  const restoreQuickAddFocus = useCallback((sectionKey: string) => {
    const opener = quickAddOpenerRef.current
    quickAddOpenerRef.current = null
    requestAnimationFrame(() => {
      if (opener?.isConnected) {
        opener.focus({ preventScroll: true })
        return
      }
      headerAddButtonRefs.current.get(sectionKey)?.focus({ preventScroll: true })
    })
  }, [])

  const handleQuickAddTrigger = useCallback(
    (section: LinearGroupSection, event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (event.shiftKey || !defaultTeam) {
        openFullCreateModal()
        return
      }
      quickAddOpenerRef.current = event.currentTarget
      quickAddInstanceRef.current += 1
      setQuickAdd({ key: section.key, instanceId: quickAddInstanceRef.current })
    },
    [defaultTeam, openFullCreateModal]
  )

  const handleBoardMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return
    }
    const target = event.target instanceof HTMLElement ? event.target : null
    if (
      !target ||
      target.closest('button, a, input, textarea, select, [draggable="true"], [role="button"]')
    ) {
      return
    }
    const container = scrollRef.current
    if (!container || container.scrollWidth <= container.clientWidth) {
      return
    }
    panCleanupRef.current?.()
    panStateRef.current = {
      startX: event.clientX,
      scrollLeft: container.scrollLeft
    }
    setPanning(true)

    const onMouseMove = (moveEvent: MouseEvent): void => {
      const pan = panStateRef.current
      if (!pan || !scrollRef.current) {
        return
      }
      scrollRef.current.scrollLeft = pan.scrollLeft - (moveEvent.clientX - pan.startX)
    }
    const teardown = (): void => {
      panStateRef.current = null
      panCleanupRef.current = null
      setPanning(false)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', teardown)
      window.removeEventListener('blur', teardown)
    }
    panCleanupRef.current = teardown
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', teardown)
    window.addEventListener('blur', teardown)
  }, [])

  const inheritedAssigneeId =
    linearAttributeFilter.assignee?.kind === 'user' ? linearAttributeFilter.assignee.id : null
  const inheritedPriority =
    linearAttributeFilter.priorities.length === 1 ? linearAttributeFilter.priorities[0] : undefined

  const visibleSections = linearBoardSections
    .map((section) =>
      stagePreset === 'all'
        ? section
        : {
            ...section,
            issues: section.issues.filter((issue) =>
              matchesLinearStagePreset(issue.state.type, stagePreset)
            )
          }
    )
    .filter((section) => {
      if (
        section.issues.length === 0 &&
        section.state &&
        !matchesLinearStagePreset(section.state.type, stagePreset)
      ) {
        return false
      }
      if (section.issues.length > 0) {
        return true
      }
      // Always reveal empty workflow columns while dragging so you can drop into any stage.
      return showEmptyColumns || linearBoardDraggingIssueId !== null
    })

  return (
    <div
      ref={scrollRef}
      onMouseDown={handleBoardMouseDown}
      className={cn(
        'flex h-full min-h-0 flex-1 items-start gap-2.5 overflow-x-auto overflow-y-hidden p-3 scrollbar-sleek',
        panning ? 'cursor-grabbing select-none' : 'cursor-grab'
      )}
    >
      {visibleSections.map((section) => {
        const isDragTarget = linearBoardDragOverKey === section.key
        const activeQuickAdd = quickAdd?.key === section.key ? quickAdd : null
        const isQuickAddOpen = activeQuickAdd !== null && defaultTeam !== null
        const quickAddPriority =
          section.priority !== undefined ? section.priority : inheritedPriority
        const quickAddTeam =
          availableTeams.find((team) => team.id === section.teamId) ??
          (section.stateTeamIds &&
          section.stateTeamIds.length > 0 &&
          defaultTeam &&
          !section.stateTeamIds.includes(defaultTeam.id)
            ? availableTeams.find((team) => section.stateTeamIds?.includes(team.id))
            : undefined) ??
          defaultTeam

        return (
          <section
            key={section.key}
            onDragOver={(event) => handleLinearBoardDragOver(section, event)}
            onDragLeave={(event) => {
              const related = event.relatedTarget instanceof Node ? event.relatedTarget : null
              if (!event.currentTarget.contains(related)) {
                setLinearBoardDragOverKey((current) => (current === section.key ? null : current))
              }
            }}
            onDrop={(event) => void handleLinearBoardDrop(section, event)}
            className={cn(
              'group/col flex max-h-full w-[316px] shrink-0 cursor-default flex-col rounded-lg border border-border bg-[color-mix(in_srgb,var(--foreground)_2.5%,var(--editor-surface))] transition-[border-color,box-shadow,background-color]',
              isDragTarget && 'border-ring/70 bg-accent/25 ring-1 ring-ring/60'
            )}
          >
            <div className="flex h-10 flex-none items-center justify-between gap-2 px-2.5">
              <div className="flex min-w-0 items-center gap-2">
                {section.state ? (
                  <LinearStatusIcon type={section.state.type} color={section.state.color} />
                ) : section.priority !== undefined ? (
                  <LinearPriorityIcon priority={section.priority} className="size-3.5" />
                ) : null}
                <h3 className="truncate text-[13px] font-medium text-foreground">
                  {section.label}
                </h3>
                <span className="shrink-0 text-xs font-medium text-muted-foreground">
                  {section.issues.length}
                </span>
              </div>
              {availableTeams.length > 0 ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      ref={(node) => {
                        headerAddButtonRefs.current.set(section.key, node)
                      }}
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      onClick={(event) => handleQuickAddTrigger(section, event)}
                      aria-label={t(
                        'auto.components.TaskPage.linearAddIssueToSection',
                        'Add issue to {{value0}}',
                        { value0: section.label }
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
              ) : null}
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2 scrollbar-sleek">
              {section.issues.map((issue) => {
                const attachedWorkspace = findLinearIssueWorkspaceAttachmentInIndex(
                  linearIssueAttachmentIndex,
                  issue
                )
                const teamLabel =
                  selectedLinearWorkspaceId === 'all' && issue.workspaceName
                    ? `${issue.workspaceName} / ${issue.team.name}`
                    : issue.team.name
                const updating = linearBoardUpdatingIssueIds.has(issue.id)

                return (
                  <LinearBoardCard
                    key={issue.id}
                    issue={issue}
                    selected={issue.id === selectedLinearIssueId}
                    dragging={linearBoardDraggingIssueId === issue.id}
                    updating={updating}
                    draggable={linearStatusBoardEnabled && !updating}
                    teamLabel={teamLabel}
                    attachedWorkspace={attachedWorkspace !== null}
                    attachedWorkspaceLabel={
                      attachedWorkspace ? getWorktreeAttachmentLabel(attachedWorkspace) : null
                    }
                    displayProperties={effectiveLinearDisplayProperties}
                    groupedByStatus={linearStatusBoardEnabled}
                    sourceContext={linearTaskSourceContext}
                    onDragStart={(event) => handleLinearBoardCardDragStart(issue, event)}
                    onDragEnd={() => {
                      setLinearBoardDraggingIssueId(null)
                      setLinearBoardDragOverKey(null)
                    }}
                    onOpenDetail={() => openLinearDetailPage(issue)}
                    onOpenOrUse={() => handleOpenOrUseLinearItem(issue)}
                  />
                )
              })}

              {isQuickAddOpen && quickAddTeam && activeQuickAdd ? (
                <LinearColumnQuickAdd
                  key={activeQuickAdd.instanceId}
                  teamId={quickAddTeam.id}
                  workspaceId={quickAddTeam.workspaceId}
                  stateId={section.stateId}
                  targetStateName={section.state?.name}
                  priority={quickAddPriority}
                  assigneeId={section.assigneeId ?? inheritedAssigneeId}
                  projectId={selectedLinearProject?.id ?? null}
                  sourceContext={linearTaskSourceContext}
                  onCreated={() => {
                    const submittedId = activeQuickAdd.instanceId
                    setQuickAdd((current) => (current?.instanceId === submittedId ? null : current))
                    setLinearRefreshNonce((n) => n + 1)
                  }}
                  onCancel={() => {
                    const canceledId = activeQuickAdd.instanceId
                    setQuickAdd((current) => (current?.instanceId === canceledId ? null : current))
                    restoreQuickAddFocus(section.key)
                  }}
                />
              ) : null}

              {availableTeams.length > 0 && !isQuickAddOpen ? (
                <button
                  type="button"
                  onClick={(event) => handleQuickAddTrigger(section, event)}
                  title={t(
                    'auto.components.TaskPage.linearQuickAddTooltip',
                    'Add issue (hold Shift for full form)'
                  )}
                  className="flex h-7 w-full cursor-pointer items-center justify-center gap-1 rounded-md text-2xs font-medium text-muted-foreground opacity-70 transition hover:bg-accent/50 hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Plus className="size-3.5" />
                  <span>{t('auto.components.TaskPage.linearAddIssueShort', 'Add issue')}</span>
                </button>
              ) : null}
            </div>
          </section>
        )
      })}
    </div>
  )
}
