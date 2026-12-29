import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { CreateWorkspaceFromProjectRow } from './use-create-workspace-from-project-row'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'
import type { ProjectRowEditors } from './use-project-row-editors'

/** The open board row for its sheets: drafts, choices and edits, and starting a workspace. */
export type ProjectRowOwner = ProjectRowEditors &
  Pick<
    OpenProjectRow,
    | 'closeProjectRow'
    | 'projectDetailCommentGroups'
    | 'projectRepoNotInOrca'
    | 'projectRowDetail'
    | 'projectRowDetailLoading'
    | 'projectRowHandoff'
    | 'projectRowItem'
    | 'setProjectRepoNotInOrca'
    | 'setProjectRowDetailError'
    | 'setProjectRowItem'
  > & {
    createWorkspaceFromProjectRow: CreateWorkspaceFromProjectRow
  }

/** What the sheets of a board row read: the row's owner, and these fields of the Tasks screen. */
export type ProjectRowSheetModel = ProjectRowOwner &
  Pick<
    ConnectionPresentationModel & ProjectBoard,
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
    | 'renderCommentComposer'
    | 'setExpandedResolvedCommentGroups'
    | 'setItemReplyDrafts'
    | 'setMergeMethodProjectRow'
    | 'setPendingHostedStateChange'
    | 'setPrFileCommentDrafts'
    | 'styles'
    | 't'
    | 'taskUiReady'
  >
