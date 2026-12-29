import { githubTaskKey, taskItemIdentity } from '../item-detail/github-task-identity'
import { translate } from '../../i18n/mobile-i18n'
import type { TaskPaginationActionsModel } from './use-mobile-tasks-task-pagination-actions'
import { clearMobileTaskCopyFeedbackTimer } from '../screen/mobile-task-copy-feedback-timer'
import { useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react'
import {
  linearComposerTeamListRead,
  linearTeamStateListRead
} from '../item-detail/mobile-task-item-detail-operations'

export function useMobileTasksListAndDetailEffects(model: TaskPaginationActionsModel) {
  const {
    actionItem,
    client,
    copiedLinkResetTimerRef,
    createSource,
    createTeamId,
    hostedRepos,
    linearMetadataItem,
    linearTeams,
    selectedLinearWorkspaceId,
    setCreateRepoId,
    setCreateTeamId,
    setLinearStates,
    setLinearStatesError,
    setLinearStatesLoading,
    setLinearSubIssueTitle,
    setLinearTeams,
    showCreateTask,
    taskStateHydrated,
    tasksSupported
  } = model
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

  const linearMetadataKey = linearMetadataItem?.key ?? null
  useEffect(() => {
    setLinearSubIssueTitle('')
  }, [linearMetadataKey])

  useEffect(() => {
    if (!tasksSupported || !linearMetadataItem || !client) {
      setLinearStates([])
      return
    }
    let stale = false
    setLinearStatesLoading(true)
    setLinearStatesError('')
    const baseParams = {
      teamId: linearMetadataItem.source.team.id,
      workspaceId: linearMetadataItem.source.workspaceId
    }
    void linearTeamStateListRead
      .request(client, baseParams)
      .then((statesResponse) => {
        if (stale) {
          return
        }
        const accepted = linearTeamStateListRead.interpret(statesResponse)
        setLinearStates(accepted.accepted ? accepted.value : [])
        if (!accepted.accepted) {
          setLinearStatesError(statesLoadFailed())
        }
      })
      .catch(() => {
        if (!stale) {
          setLinearStates([])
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
  }, [client, linearMetadataItem, tasksSupported])

  useMobileTasksItemSelectionEffects(model)

  const detailPayload =
    model.detailPayload?.provider === 'github' &&
    (actionItem?.provider !== 'github' ||
      model.detailPayload.targetKey !== githubTaskKey(actionItem.source))
      ? null
      : model.detailPayload
  return {
    ...model,
    createTeamsRead,
    detailPayload,
    retryCreateTeams,
    setItems: model.patchTaskItems,
    setTaskCopyFeedbackRootRef
  }
}

export type ListAndDetailEffectsModel = ReturnType<typeof useMobileTasksListAndDetailEffects>

export function useMobileTasksItemSelectionEffects(
  model: Pick<
    TaskPaginationActionsModel,
    | 'actionItem'
    | 'client'
    | 'detailPayload'
    | 'resetPrFiles'
    | 'setExpandedPrFilePath'
    | 'setExpandedResolvedCommentGroups'
    | 'setItemAddAssigneesDraft'
    | 'setItemAddLabelsDraft'
    | 'setItemBodyDraft'
    | 'setItemRemoveAssigneesDraft'
    | 'setItemRemoveLabelsDraft'
    | 'setItemReplyDrafts'
    | 'setItemReviewersDraft'
    | 'setItemTitleDraft'
    | 'setPrFileCommentDrafts'
  >
) {
  const {
    actionItem,
    client,
    resetPrFiles,
    setExpandedPrFilePath,
    setExpandedResolvedCommentGroups,
    setItemAddAssigneesDraft,
    setItemAddLabelsDraft,
    setItemBodyDraft,
    setItemRemoveAssigneesDraft,
    setItemRemoveLabelsDraft,
    setItemReplyDrafts,
    setItemReviewersDraft,
    setItemTitleDraft,
    setPrFileCommentDrafts
  } = model
  const actionIdentity = actionItem && taskItemIdentity(actionItem)

  const fileRevision =
    model.detailPayload?.provider === 'github'
      ? [
          model.detailPayload.targetKey,
          model.detailPayload.headSha,
          model.detailPayload.baseSha
        ].join('\0')
      : null
  useLayoutEffect(() => {
    resetPrFiles()
  }, [actionIdentity, client, fileRevision, resetPrFiles])

  // Keyed on identity: status edits, refreshes and reconnects hand over a new object for the same item.
  // The comment box is not reset: it is kept per item in its draft row.
  useEffect(() => {
    setItemTitleDraft(actionItem?.title ?? '')
    setItemBodyDraft('')
    setItemAddLabelsDraft('')
    setItemRemoveLabelsDraft('')
    setItemAddAssigneesDraft('')
    setItemRemoveAssigneesDraft('')
    setItemReviewersDraft('')
    setItemReplyDrafts({})
    setExpandedPrFilePath(null)
    resetPrFiles()
    setPrFileCommentDrafts({})
    setExpandedResolvedCommentGroups(new Set())
  }, [actionIdentity])
}

// A failed read must not read as a team with no states.
function statesLoadFailed(): string {
  return translate('tasks.filterPickers.statesFailed', "Couldn't load states. Reopen to try again.")
}
