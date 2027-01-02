import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import React, { useMemo, useCallback } from 'react'
import type { LinearIssue } from '#shared/linear/issue-types'
import {
  writeLinearBoardIssueDragData,
  readLinearBoardIssueDragData
} from '@/lib/work-items/linear/linear-board-drag-payload'
import { linearTeamStates } from '@/runtime/linear/runtime-linear-project-client'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { LinearDisplayProperty } from '#shared/linear/issue-view-resume-state'
import { groupLinearIssues } from './task-page-linear-issue-grouping'
import type { LinearGroupSection } from './task-page-linear-issue-grouping'

import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useTeamsStates } from '@/lib/work-items/linear/useIssueMetadata'
import type { LinearWorkflowState } from '#shared/linear/workspace-types'

export function useTaskPageLinearBoard(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'accountScope'
    | 'providerStatus'
    | 'sourceState'
    | 'sourceHosts'
    | 'linearView'
    | 'linearBoardDrag'
    | 'linearListPage'
  >
) {
  const t = useTranslate()
  const { settings } = groups.taskPage
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { linearConnected } = groups.providerStatus
  const { taskSource } = groups.sourceState
  const { linearTaskSourceContext } = groups.sourceHosts
  const {
    linearViewMode,
    linearGroupBy,
    linearOrderBy,
    setLinearDisplayProperties,
    setLinearTeamPropertyTouched
  } = groups.linearView
  const {
    linearBoardDraggingIssueId,
    setLinearBoardDraggingIssueId,
    setLinearBoardDragOverKey,
    linearBoardUpdatingIssueIds,
    setLinearBoardUpdatingIssueIds
  } = groups.linearBoardDrag
  const { filteredLinearIssues, pagedLinearIssues } = groups.linearListPage
  const { invalidateLinearIssueLists } = appStoreActions
  const linearStatusBoardEnabled = linearGroupBy === 'none' || linearGroupBy === 'status'
  const singleBoardTeam = useMemo(
    () =>
      taskSource === 'linear' &&
      linearConnected &&
      linearViewMode === 'board' &&
      linearStatusBoardEnabled
        ? resolveSingleBoardTeam(pagedLinearIssues, selectedLinearWorkspaceId)
        : null,
    [
      taskSource,
      linearConnected,
      linearViewMode,
      linearStatusBoardEnabled,
      pagedLinearIssues,
      selectedLinearWorkspaceId
    ]
  )
  const singleBoardTeamIds = useMemo(
    () => (singleBoardTeam ? [singleBoardTeam.id] : []),
    [singleBoardTeam]
  )
  const providerSettings = useMemo(
    () => linearTaskSourceContext ?? defaultScopeSource(settings),
    [linearTaskSourceContext, settings]
  )
  const teamStates = useTeamsStates(
    singleBoardTeamIds,
    providerSettings,
    singleBoardTeam?.workspaceId
  )
  const boardWorkflowStates =
    singleBoardTeam && !teamStates.loading && !teamStates.error && teamStates.data.length > 0
      ? teamStates.data
      : undefined
  const linearBoardSections = useMemo(
    () =>
      groupLinearIssues(
        pagedLinearIssues,
        linearGroupBy === 'none' ? 'status' : linearGroupBy,
        linearOrderBy,
        t,
        boardWorkflowStates
      ),
    [pagedLinearIssues, linearGroupBy, linearOrderBy, t, boardWorkflowStates]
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
        const states = await linearTeamStates(
          linearTaskSourceContext ?? defaultScopeSource(settings),
          issue.team.id,
          issue.workspaceId
        )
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
        const nextState: LinearIssue['state'] = {
          name: workflowState.name,
          type: workflowState.type,
          color: workflowState.color,
          position: workflowState.position
        }
        const scope = getLinearSourceScope(linearTaskSourceContext ?? defaultScopeSource(settings))
        const result = await writeLinearIssue(
          issue,
          { state: nextState },
          linearTaskSourceContext ?? defaultScopeSource(settings),
          () =>
            linearUpdateIssue(
              linearTaskSourceContext ?? defaultScopeSource(settings),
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
      linearTaskSourceContext,
      settings,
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
  return {
    linearBoardSections,
    linearStatusBoardEnabled,
    handleLinearBoardCardDragStart,
    handleLinearBoardDragOver,
    handleLinearBoardDrop,
    toggleLinearDisplayProperty
  }
}

function resolveSingleBoardTeam(
  issues: readonly LinearIssue[],
  selectedWorkspaceId: string | null | undefined
): { id: string; workspaceId: string | null | undefined } | null {
  if (issues.length === 0) {
    return null
  }
  const first = issues[0]
  if (!first.team.id) {
    return null
  }
  const workspaceId =
    first.workspaceId ??
    (selectedWorkspaceId && selectedWorkspaceId !== 'all' ? selectedWorkspaceId : undefined)
  if (selectedWorkspaceId === 'all' && !workspaceId) {
    return null
  }
  for (let i = 1; i < issues.length; i += 1) {
    const issue = issues[i]
    if (
      issue.team.id !== first.team.id ||
      (issue.workspaceId ?? undefined) !== (first.workspaceId ?? undefined)
    ) {
      return null
    }
  }
  return { id: first.team.id, workspaceId }
}

function getLinearStatusSectionState(section: LinearGroupSection): LinearIssue['state'] | null {
  if (!section.key.startsWith('status:')) {
    return null
  }
  return section.issues[0]?.state ?? section.state ?? null
}

function findLinearWorkflowStateForStatus(
  states: LinearWorkflowState[],
  targetState: LinearIssue['state']
): LinearWorkflowState | undefined {
  return (
    states.find((state) => state.name === targetState.name && state.type === targetState.type) ??
    states.find((state) => state.name === targetState.name)
  )
}
