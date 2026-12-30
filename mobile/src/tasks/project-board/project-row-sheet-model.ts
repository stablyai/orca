import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { CreateWorkspaceFromProjectRow } from './use-create-workspace-from-project-row'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'
import type { ProjectRowEditors } from './use-project-row-editors'

/** The open board row for its sheets: its comment draft and changes, and starting a workspace. */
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
    | 'setProjectRowItem'
  > & {
    createWorkspaceFromProjectRow: CreateWorkspaceFromProjectRow
  }

/** What the sheets of a board row read: the row's owner, and these fields of the Tasks screen. */
export type ProjectRowSheetModel = ProjectRowOwner &
  Pick<
    ConnectionPresentationModel & ProjectBoard,
    | 'activeProjectLabel'
    | 'colors'
    | 'copiedLinkKey'
    | 'copyTaskLink'
    | 'expandedResolvedCommentGroups'
    | 'renderCommentComposer'
    | 'setExpandedResolvedCommentGroups'
    | 'setMergeMethodProjectRow'
    | 'setPendingHostedStateChange'
    | 'styles'
    | 't'
    | 'taskUiReady'
  >
