import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import type { TaskPageLinearListProjectionModel } from './use-task-page-linear-list-projection'
import React, { useMemo, useCallback, useRef } from 'react'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import {
  writeLinearBoardIssueDragData,
  readLinearBoardIssueDragData
} from '@/lib/work-items/linear/linear-board-drag-payload'
import { linearTeamStates } from '@/runtime/linear/runtime-linear-project-client'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import type { LinearDisplayProperty } from '../../../../../../shared/linear/issue-view-resume-state'
import { groupLinearIssues } from './task-page-linear-issue-grouping'
import type { LinearGroupSection } from './task-page-linear-issue-grouping'

import { linearScopeSource } from '@/runtime/linear/linear-host-scope'
import { useTeamsStates } from '@/lib/work-items/linear/useIssueMetadata'
import type { LinearWorkflowState } from '../../../../../../shared/linear/workspace-types'

export function useTaskPageLinearBoard(model: TaskPageLinearListProjectionModel) {
  const {
    settings,
    invalidateLinearIssueLists,
    linearTaskSourceContext,
    selectedLinearWorkspaceId,
    availableTeams,
    linearTeamSelection,
    linearViewMode,
    linearGroupBy,
    linearOrderBy,
    setLinearDisplayProperties,
    setLinearTeamPropertyTouched,
    linearBoardDraggingIssueId,
    setLinearBoardDraggingIssueId,
    setLinearBoardDragOverKey,
    linearBoardUpdatingIssueIds,
    setLinearBoardUpdatingIssueIds,
    filteredLinearIssues,
    orderedLinearIssues
  } = model
  const linearStatusBoardEnabled = linearGroupBy === 'none' || linearGroupBy === 'status'
  const scopedWorkspaceId =
    selectedLinearWorkspaceId && selectedLinearWorkspaceId !== 'all'
      ? selectedLinearWorkspaceId
      : null
  const boardTeamIds = useMemo(() => {
    if (linearViewMode !== 'board' || !linearStatusBoardEnabled || !scopedWorkspaceId) {
      return [] as string[]
    }
    const workspaceTeams = availableTeams.filter(
      (team) => !team.workspaceId || team.workspaceId === scopedWorkspaceId
    )
    if (linearTeamSelection.size > 0) {
      return workspaceTeams
        .filter((team) => linearTeamSelection.has(team.id))
        .map((team) => team.id)
    }
    return workspaceTeams.map((team) => team.id)
  }, [
    availableTeams,
    linearStatusBoardEnabled,
    linearTeamSelection,
    linearViewMode,
    scopedWorkspaceId
  ])
  const providerSettings = linearTaskSourceContext ?? linearScopeSource(settings)
  const boardStates = useTeamsStates(boardTeamIds, providerSettings, scopedWorkspaceId)
  const linearBoardSections = useMemo(
    () =>
      groupLinearIssues(
        orderedLinearIssues,
        linearGroupBy === 'none' ? 'status' : linearGroupBy,
        linearOrderBy,
        translate,
        linearStatusBoardEnabled ? boardStates.data : undefined
      ),
    [orderedLinearIssues, linearGroupBy, linearOrderBy, linearStatusBoardEnabled, boardStates.data]
  )
  const handleLinearBoardCardDragStart = useCallback(
    (issue: LinearIssue, event: React.DragEvent<HTMLDivElement>) => {
      if (!linearStatusBoardEnabled || linearBoardUpdatingIssueIds.has(issue.id)) {
        event.preventDefault()
        return
      }
      if (!writeLinearBoardIssueDragData(event.dataTransfer, issue.id)) {
        event.preventDefault()
        return
      }
      setLinearBoardDraggingIssueId(issue.id)
    },
    [linearBoardUpdatingIssueIds, linearStatusBoardEnabled, setLinearBoardDraggingIssueId]
  )
  const handleLinearBoardDragOver = useCallback(
    (section: LinearGroupSection, event: React.DragEvent<HTMLElement>) => {
      if (!linearStatusBoardEnabled || !getLinearStatusSectionState(section)) {
        return
      }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setLinearBoardDragOverKey(section.key)
    },
    [linearStatusBoardEnabled, setLinearBoardDragOverKey]
  )
  const filteredLinearIssuesRef = useRef(filteredLinearIssues)
  filteredLinearIssuesRef.current = filteredLinearIssues
  const handleLinearBoardDrop = useCallback(
    async (section: LinearGroupSection, event: React.DragEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      setLinearBoardDragOverKey(null)
      const targetState = getLinearStatusSectionState(section)
      if (!linearStatusBoardEnabled || !targetState) {
        return
      }
      const draggedIssue = readLinearBoardIssueDragData(event.dataTransfer)
      const issueId =
        draggedIssue.status === 'issue'
          ? draggedIssue.issueId
          : draggedIssue.status === 'hidden'
            ? linearBoardDraggingIssueId
            : null
      const issue = filteredLinearIssues.find((item) => item.id === issueId)
      if (
        !issue ||
        linearBoardUpdatingIssueIds.has(issue.id) ||
        (issue.state.name === targetState.name && issue.state.type === targetState.type)
      ) {
        return
      }
      setLinearBoardUpdatingIssueIds((prev) => {
        const next = new Set(prev)
        next.add(issue.id)
        return next
      })
      try {
        const states = await linearTeamStates(providerSettings, issue.team.id, issue.workspaceId)
        const workflowState = findLinearWorkflowStateForStatus(states, targetState)
        if (!workflowState) {
          toast.error(
            translate(
              'auto.components.TaskPage.745ae567d4',
              '"{{value0}}" is not available for {{value1}}',
              {
                value0: targetState.name,
                value1: issue.team.name
              }
            )
          )
          return
        }
        const latestIssue = filteredLinearIssuesRef.current.find((item) => item.id === issue.id)
        if (
          latestIssue &&
          (latestIssue.state.name !== issue.state.name ||
            latestIssue.state.type !== issue.state.type)
        ) {
          return
        }
        const nextState: LinearIssue['state'] = {
          name: workflowState.name,
          type: workflowState.type,
          color: workflowState.color
        }
        const scope = getLinearSourceScope(providerSettings)
        const result = await writeLinearIssue(issue, { state: nextState }, providerSettings, () =>
          linearUpdateIssue(
            providerSettings,
            issue.id,
            { stateId: workflowState.id },
            issue.workspaceId
          )
        )
        if (result.ok === false) {
          toast.error(
            taskProviderErrorMessage(result) ||
              translate('auto.components.TaskPage.6775c05483', 'Failed to update Linear state')
          )
          return
        }
        invalidateLinearIssueLists({
          scope
        })
        useAppStore.getState().recordFeatureInteraction('linear-tasks')
      } catch {
        toast.error(
          translate('auto.components.TaskPage.6775c05483', 'Failed to update Linear state')
        )
      } finally {
        setLinearBoardUpdatingIssueIds((prev) => {
          const next = new Set(prev)
          next.delete(issue.id)
          return next
        })
      }
    },
    [
      filteredLinearIssues,
      invalidateLinearIssueLists,
      linearBoardDraggingIssueId,
      linearBoardUpdatingIssueIds,
      linearStatusBoardEnabled,
      providerSettings,
      setLinearBoardDragOverKey,
      setLinearBoardUpdatingIssueIds
    ]
  )
  const toggleLinearDisplayProperty = useCallback(
    (property: LinearDisplayProperty): void => {
      if (property === 'team') {
        setLinearTeamPropertyTouched(true)
      }
      setLinearDisplayProperties((prev) => {
        const next = new Set(prev)
        if (next.has(property)) {
          next.delete(property)
        } else {
          next.add(property)
        }
        return next
      })
    },
    [setLinearTeamPropertyTouched, setLinearDisplayProperties]
  )
  const nextModel = model as typeof model & {
    linearBoardSections: typeof linearBoardSections
    linearStatusBoardEnabled: typeof linearStatusBoardEnabled
    handleLinearBoardCardDragStart: typeof handleLinearBoardCardDragStart
    handleLinearBoardDragOver: typeof handleLinearBoardDragOver
    handleLinearBoardDrop: typeof handleLinearBoardDrop
    toggleLinearDisplayProperty: typeof toggleLinearDisplayProperty
  }
  nextModel.linearBoardSections = linearBoardSections
  nextModel.linearStatusBoardEnabled = linearStatusBoardEnabled
  nextModel.handleLinearBoardCardDragStart = handleLinearBoardCardDragStart
  nextModel.handleLinearBoardDragOver = handleLinearBoardDragOver
  nextModel.handleLinearBoardDrop = handleLinearBoardDrop
  nextModel.toggleLinearDisplayProperty = toggleLinearDisplayProperty
  return nextModel
}
export type TaskPageLinearBoardModel = ReturnType<typeof useTaskPageLinearBoard>

export function getLinearStatusSectionState(
  section: LinearGroupSection
): LinearIssue['state'] | null {
  if (!section.key.startsWith('status:')) {
    return null
  }
  return section.state ?? section.issues[0]?.state ?? null
}

export function findLinearWorkflowStateForStatus(
  states: LinearWorkflowState[],
  targetState: LinearIssue['state']
): LinearWorkflowState | undefined {
  const targetType = targetState.type.toLowerCase()
  return states.find(
    (state) => state.name === targetState.name && state.type.toLowerCase() === targetType
  )
}
