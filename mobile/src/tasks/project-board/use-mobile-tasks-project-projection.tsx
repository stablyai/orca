import type { WorkspaceAndProjectStateModel } from './use-mobile-tasks-workspace-and-project-state'
import { isHostedTaskRepo, listTaskSourceRepos } from '../repositories/hosted-repo-selection'
import { useMemo } from 'react'
import { groupDetailComments } from '../item-detail/mobile-tasks-item-comments'
import { pickerRepos } from '../../../../src/shared/project/catalog/hidden-projects'

export function useMobileTasksProjectProjection(model: WorkspaceAndProjectStateModel) {
  const {
    actionItem,
    client,
    connState,
    linearStatusPickerItem,
    projectRowDetail,
    repos,
    effectiveRepoIds,
    taskStateHydrated,
    tasksSupportState
  } = model
  // Memoize grouping so detail-text edits do not regroup unchanged comments.
  const projectDetailCommentGroups = useMemo(
    () =>
      groupDetailComments(projectRowDetail?.provider === 'github' ? projectRowDetail.comments : []),
    [projectRowDetail]
  )
  const linearMetadataItem = actionItem?.provider === 'linear' ? actionItem : linearStatusPickerItem
  const tasksSupported =
    connState === 'connected' &&
    client != null &&
    tasksSupportState.kind === 'supported' &&
    tasksSupportState.client === client
  const tasksUnsupported =
    connState === 'connected' &&
    client != null &&
    tasksSupportState.kind === 'unsupported' &&
    tasksSupportState.client === client
  const taskUiReady = tasksSupported && taskStateHydrated
  const hostedRepos = useMemo(() => repos.filter(isHostedTaskRepo), [repos])
  // Hidden projects stay out of the Start work picker, as desktop's composer does.
  const workspaceRepos = useMemo(() => pickerRepos(repos), [repos])
  const reposById = useMemo(() => new Map(repos.map((repo) => [repo.id, repo])), [repos])
  const selectedHostedRepos = useMemo(
    () => listTaskSourceRepos(hostedRepos, effectiveRepoIds),
    [effectiveRepoIds, hostedRepos]
  )
  return {
    ...model,
    projectDetailCommentGroups,
    linearMetadataItem,
    tasksSupported,
    tasksUnsupported,
    taskUiReady,
    hostedRepos,
    workspaceRepos,
    reposById,
    selectedHostedRepos
  }
}

export type ProjectProjectionModel = ReturnType<typeof useMobileTasksProjectProjection>
