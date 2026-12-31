import type { CreateWorkspaceFromProjectRow } from './use-create-workspace-from-project-row'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectRowEditors } from './use-project-row-editors'

/** The open board row: its changes, and starting a workspace. */
export type ProjectRowOwner = ProjectRowEditors &
  Pick<
    OpenProjectRow,
    | 'closeProjectRow'
    | 'projectRepoNotInOrca'
    | 'projectRowItem'
    | 'setProjectRepoNotInOrca'
    | 'setProjectRowItem'
  > & {
    createWorkspaceFromProjectRow: CreateWorkspaceFromProjectRow
  }
