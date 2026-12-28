import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { CreateWorkspaceFromProjectRow } from './use-create-workspace-from-project-row'
import type { ProjectRowEditors } from './use-project-row-editors'

/** What the open board row can do: edit itself, and start a workspace. */
export type ProjectRowActions = ProjectRowEditors & {
  createWorkspaceFromProjectRow: CreateWorkspaceFromProjectRow
}

/** What the sheets of a board row read: the row's own actions, and these fields of the Tasks screen. */
export type ProjectRowSheetModel = ProjectRowActions &
  Pick<
    ConnectionPresentationModel,
    | 'activeProjectLabel'
    | 'colorScheme'
    | 'colors'
    | 'copiedLinkKey'
    | 'copyTaskLink'
    | 'expandedPrFilePath'
    | 'expandedResolvedCommentGroups'
    | 'githubProjectTable'
    | 'itemReplyDrafts'
    | 'prFileCommentDrafts'
    | 'prFileContents'
    | 'prFileLoadingPath'
    | 'projectDetailCommentGroups'
    | 'projectRowDetail'
    | 'projectRowDetailError'
    | 'projectRowDetailLoading'
    | 'projectRowHandoff'
    | 'projectRowItem'
    | 'renderCommentComposer'
    | 'setExpandedResolvedCommentGroups'
    | 'setItemReplyDrafts'
    | 'setMergeMethodProjectRow'
    | 'setPendingHostedStateChange'
    | 'setPrFileCommentDrafts'
    | 'setProjectRowDetailError'
    | 'styles'
    | 't'
    | 'taskUiReady'
  >
