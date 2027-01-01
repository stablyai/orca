import { taskItemIdentity, taskItemResultKey } from '../item-detail/github-task-identity'
import type { OpenTaskItem } from '../item-detail/use-open-task-item'
import { translate } from '../../i18n/mobile-i18n'
import type { TaskPaginationActionsModel } from './use-mobile-tasks-task-pagination-actions'
import { clearMobileTaskCopyFeedbackTimer } from '../screen/mobile-task-copy-feedback-timer'
import { useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react'
import {
  linearComposerTeamListRead,
  linearTeamStateListRead
} from '../item-detail/mobile-task-item-detail-operations'

export function useMobileTasksListAndDetailEffects(
  model: TaskPaginationActionsModel,
  openItem: OpenTaskItem
) {
  const { actionItem } = openItem
  const {
    client,
    copiedLinkResetTimerRef,
    createSource,
    createTeamId,
    hostedRepos,
    linearStatusPickerItem,
    linearTeams,
    selectedLinearWorkspaceId,
    setCreateRepoId,
    setCreateTeamId,
    setLinearStates,
    setLinearStatesError,
    setLinearStatesLoading,
    setLinearTeams,
    showCreateTask,
    taskStateHydrated,
    tasksSupported
  } = model
  const linearMetadataItem = actionItem?.provider === 'linear' ? actionItem : linearStatusPickerItem
  const setTaskCopyFeedbackRootRef = useCallback((node: unknown): void => {
    if (node !== null) {
      return
    }
    // Why: copied-link feedback is screen-local; clear the pending reset when
    // the Tasks screen detaches without a passive cleanup-only Effect.
    clearMobileTaskCopyFeedbackTimer(copiedLinkResetTimerRef)
  }, [])

  const [createTeamsRead, setCreateTeamsRead] = useState<'loading' | 'failed' | 'done'>('done')
  const [createTeamsAttempt, setCreateTeamsAttempt] = useState(0)
  const retryCreateTeams = useCallback(() => setCreateTeamsAttempt((attempt) => attempt + 1), [])

  // The team from before the sheet's own read: only that one may give way to the first team it returns.
  const provisionalTeamIdRef = useRef<string | null>(null)
  const openingRef = useRef(true)
  useEffect(() => {
    if (!showCreateTask) {
      openingRef.current = true
      provisionalTeamIdRef.current = createTeamId
    } else if (createSource === 'linear' && linearTeams[0]) {
      const leftover = openingRef.current && !linearTeams.some((team) => team.id === createTeamId)
      openingRef.current = false
      if (!createTeamId || leftover) {
        provisionalTeamIdRef.current = linearTeams[0].id
        setCreateTeamId(linearTeams[0].id)
      }
    }
  }, [createSource, createTeamId, linearTeams, setCreateTeamId, showCreateTask])

  // Under "All" the host answers for its active workspace.
  const createWorkspaceIdRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    createWorkspaceIdRef.current =
      selectedLinearWorkspaceId === 'all' ? null : selectedLinearWorkspaceId
  }, [selectedLinearWorkspaceId])
  useEffect(() => {
    if (!tasksSupported || !taskStateHydrated || !showCreateTask) {
      return
    }
    if (createSource !== 'linear') {
      // A chosen repo whose host drops stays chosen: another repo must not take its issue.
      setCreateRepoId((current) => current ?? hostedRepos[0]?.id ?? null)
      return
    }
    if (!client) {
      return
    }
    let stale = false
    setCreateTeamsRead('loading')
    const workspaceId = createWorkspaceIdRef.current
    void linearComposerTeamListRead
      .request(client, workspaceId ? { workspaceId } : undefined)
      .then((response) => {
        if (stale) {
          return
        }
        const accepted = linearComposerTeamListRead.interpret(response)
        // A failed read keeps the teams the screen already has.
        setCreateTeamsRead(accepted.accepted ? 'done' : 'failed')
        // If another workspace was chosen meanwhile, the screen reads its teams itself.
        if (accepted.accepted && workspaceId === createWorkspaceIdRef.current) {
          const teams = accepted.value
          setLinearTeams(teams)
          const provisional = provisionalTeamIdRef.current
          provisionalTeamIdRef.current = null
          setCreateTeamId((current) =>
            current && (current !== provisional || teams.some((team) => team.id === current))
              ? current
              : (teams[0]?.id ?? null)
          )
        }
      })
      .catch(() => {
        if (!stale) {
          setCreateTeamsRead('failed')
        }
      })
    return () => {
      stale = true
    }
  }, [
    client,
    createSource,
    createTeamsAttempt,
    hostedRepos,
    showCreateTask,
    taskStateHydrated,
    tasksSupported
  ])

  const linearTeamId = linearMetadataItem?.source.team.id
  const linearWorkspaceId = linearMetadataItem?.source.workspaceId
  const picksLinearStatus = linearStatusPickerItem !== null
  const [statesAttempt, setStatesAttempt] = useState(0)
  const retryLinearStates = useCallback(() => setStatesAttempt((attempt) => attempt + 1), [])
  const statesAskedRef = useRef<string | null>(null)
  const statesTeamRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!tasksSupported || !linearTeamId || !client) {
      return
    }
    // Read ahead once, then again each time the sheet opens, which also retries a failed read.
    if (!picksLinearStatus && statesAskedRef.current === linearTeamId) {
      return
    }
    statesAskedRef.current = linearTeamId
    let stale = false
    // A team's states stay up while they are read again, and while the sheet closes.
    if (statesTeamRef.current !== linearTeamId) {
      statesTeamRef.current = null
      setLinearStates([])
      setLinearStatesLoading(true)
    }
    setLinearStatesError('')
    const baseParams = { teamId: linearTeamId, workspaceId: linearWorkspaceId }
    void linearTeamStateListRead
      .request(client, baseParams)
      .then((statesResponse) => {
        if (stale) {
          return
        }
        const accepted = linearTeamStateListRead.interpret(statesResponse)
        if (!accepted.accepted) {
          throw new Error(statesLoadFailed())
        }
        statesTeamRef.current = linearTeamId
        setLinearStates(accepted.value)
      })
      .catch(() => {
        if (!stale && statesTeamRef.current !== linearTeamId) {
          setLinearStatesError(statesLoadFailed())
        }
      })
      .finally(() => {
        if (!stale) {
          setLinearStatesLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [client, linearTeamId, linearWorkspaceId, picksLinearStatus, statesAttempt, tasksSupported])

  // A change whose answer was lost can still have gone through.
  const { clearItemFailure, itemFailures, items } = model
  useEffect(() => {
    for (const { key, wanted } of itemFailures) {
      const landed = (wanted ? [actionItem, ...items] : []).some(
        (item) =>
          item &&
          item.provider !== 'gitlabTodo' &&
          item.status === wanted &&
          taskItemResultKey(item) === key
      )
      if (landed) {
        clearItemFailure(key)
      }
    }
  }, [actionItem, clearItemFailure, itemFailures, items])

  // Keyed on identity: status edits, refreshes and reconnects hand over a new object for the same item.
  const actionIdentity = actionItem && taskItemIdentity(actionItem)
  useEffect(() => {
    model.setExpandedResolvedCommentGroups(new Set())
  }, [actionIdentity])

  return {
    ...model,
    ...openItem,
    createTeamsRead,
    retryCreateTeams,
    retryLinearStates,
    setItems: model.patchTaskItems,
    setTaskCopyFeedbackRootRef
  }
}

export type ListAndDetailEffectsModel = ReturnType<typeof useMobileTasksListAndDetailEffects>

// A failed read must not read as a team with no states.
function statesLoadFailed(): string {
  return translate('tasks.filterPickers.statesFailed', "Couldn't load states.")
}
