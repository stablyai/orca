import { useMobileTasksRouteAndItemState } from './screen-state/use-mobile-tasks-route-and-item-state'
import { useMobileTasksWorkspaceAndProjectState } from './project-board/use-mobile-tasks-workspace-and-project-state'
import { useMobileTasksProjectProjection } from './project-board/use-mobile-tasks-project-projection'
import { useOpenProjectRow } from './project-board/use-open-project-row'
import { useProjectBoard } from './project-board/use-project-board'
import { useProjectBoardRepositories } from './project-board/use-project-board-repositories'
import { useProjectBoardState } from './project-board/use-project-board-state'
import { useMobileTasksItemReviewers } from './item-detail/use-mobile-tasks-item-reviewers'
import { useMobileTasksClientSettingsActions } from './screen-state/use-mobile-tasks-client-settings-actions'
import { useMobileTasksRuntimeHydration } from './screen-state/use-mobile-tasks-runtime-hydration'
import { useMobileTasksProviderLoadActions } from './task-list/use-mobile-tasks-provider-load-actions'
import { useTaskStreams } from './task-list/use-task-streams'
import { useMobileTasksTaskListLoading } from './task-list/use-mobile-tasks-task-list-loading'
import { useMobileTasksTaskPaginationActions } from './task-list/use-mobile-tasks-task-pagination-actions'
import { useMobileTasksListLoadEffects } from './task-list/use-mobile-tasks-list-load-effects'
import { useMobileTasksListAndDetailEffects } from './task-list/use-mobile-tasks-list-and-detail-effects'
import { useMobileTasksItemDetailMetadataEffects } from './item-detail/use-mobile-tasks-item-detail-metadata-effects'
import { useMobileTasksItemDetailLoading } from './item-detail/use-mobile-tasks-item-detail-loading'
import { useMobileTasksProjectDetailLoading } from './project-board/use-mobile-tasks-project-detail-loading'
import { useProjectRowEditorState } from './project-board/use-project-row-editor-state'
import { useProjectRowEditors } from './project-board/use-project-row-editors'
import { useCreateWorkspaceFromProjectRow } from './project-board/use-create-workspace-from-project-row'
import { useWorkspaceCreation } from './workspace-creation/use-workspace-creation'
import { useWorkspaceCreationState } from './workspace-creation/use-workspace-creation-state'
import { useMobileTasksGitlabGithubStatusActions } from './item-detail/use-mobile-tasks-gitlab-github-status-actions'
import { useMobileTasksHostedMetadataActions } from './item-detail/use-mobile-tasks-hosted-metadata-actions'
import { useMobileTasksHostedCommentReviewActions } from './item-detail/use-mobile-tasks-hosted-comment-review-actions'
import { useMobileTasksGithubCheckFileActions } from './item-detail/use-mobile-tasks-github-check-file-actions'
import { useMobileTasksGithubReplyMergeActions } from './item-detail/use-mobile-tasks-github-reply-merge-actions'
import { useMobileTasksLinearItemActions } from './providers/linear/use-mobile-tasks-linear-item-actions'
import { useMobileTasksTaskCreateActions } from './task-list/use-mobile-tasks-task-create-actions'
import { useMobileTasksDetailCommentRenderers } from './item-detail/use-mobile-tasks-detail-comment-renderers'
import { useMobileTasksPickerProjection } from './project-board/use-mobile-tasks-picker-projection'
import { useMobileTasksProviderViewProjection } from './project-board/use-mobile-tasks-provider-view-projection'
import { useTaskWorkspaces } from './task-workspaces/use-task-workspaces'
import { useMobileTasksConnectionPresentation } from './screen-state/use-mobile-tasks-connection-presentation'
import { MobileTasksLegacySurface } from './MobileTasksLegacySurface'

export function MobileTasksScreen() {
  const stage1 = useMobileTasksRouteAndItemState()
  const stage2 = useMobileTasksWorkspaceAndProjectState(stage1)
  const openProjectRow = useOpenProjectRow(stage1.setError)
  const projectBoardState = useProjectBoardState(stage1.hostId)
  const projectRowEditorState = useProjectRowEditorState(openProjectRow.projectRowItem)
  const workspaceCreationState = useWorkspaceCreationState()
  const stage3 = useMobileTasksProjectProjection(stage2)
  const stage4 = useMobileTasksItemReviewers(stage3)
  const projectBoardRepositories = useProjectBoardRepositories(stage4, projectBoardState)
  const stage5 = useMobileTasksClientSettingsActions(stage4)
  const stage6 = useMobileTasksRuntimeHydration(
    stage5,
    workspaceCreationState,
    projectBoardState,
    openProjectRow
  )
  const stage7 = useMobileTasksProviderLoadActions(stage6)
  const stage7Streams = useTaskStreams(stage7)
  const stage8 = useMobileTasksTaskListLoading(stage7Streams)
  const stage9 = useMobileTasksTaskPaginationActions(stage8)
  useMobileTasksListLoadEffects(stage9)
  const projectBoard = useProjectBoard(stage9, projectBoardState, projectBoardRepositories)
  const stage11 = useMobileTasksListAndDetailEffects(stage9)
  const stage12 = useMobileTasksItemDetailMetadataEffects(stage11)
  const stage13 = useMobileTasksItemDetailLoading(stage12)
  useMobileTasksProjectDetailLoading(
    stage13,
    openProjectRow,
    projectBoard,
    projectRowEditorState.resetProjectRowDrafts
  )
  const projectRowEditors = useProjectRowEditors(
    { ...stage13, ...projectBoard, ...openProjectRow },
    projectRowEditorState
  )
  const workspaceCreation = useWorkspaceCreation(stage13, workspaceCreationState)
  const createWorkspaceFromProjectRow = useCreateWorkspaceFromProjectRow(
    { ...stage13, ...projectBoard, ...openProjectRow },
    workspaceCreation.openWorkspaceCreate
  )
  const stage21 = useMobileTasksGitlabGithubStatusActions(stage13)
  const stage22 = useMobileTasksHostedMetadataActions(stage21)
  const stage23 = useMobileTasksHostedCommentReviewActions(stage22)
  const stage24 = useMobileTasksGithubCheckFileActions(stage23)
  const stage25 = useMobileTasksGithubReplyMergeActions(stage24)
  const stage26 = useMobileTasksLinearItemActions(stage25)
  const stage27 = useMobileTasksTaskCreateActions(stage26)
  const stage28 = useMobileTasksDetailCommentRenderers(stage27)
  const stage29 = useMobileTasksPickerProjection(stage28)
  const stage30 = useMobileTasksProviderViewProjection(stage29)
  const stage30Workspaces = useTaskWorkspaces(stage30)
  const stage31 = useMobileTasksConnectionPresentation(stage30Workspaces, projectBoard)
  return (
    <MobileTasksLegacySurface
      screen={stage31}
      projectBoard={projectBoard}
      projectRow={{ ...openProjectRow, ...projectRowEditors, createWorkspaceFromProjectRow }}
      workspaceCreation={workspaceCreation}
    />
  )
}
