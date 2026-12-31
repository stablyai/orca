import type { CreateWorkspaceFromProjectRow } from './use-create-workspace-from-project-row'
import type { OpenProjectRow } from './use-open-project-row'

/** The board's open draft, and starting a workspace for a row. */
export type ProjectRowOwner = OpenProjectRow & {
  createWorkspaceFromProjectRow: CreateWorkspaceFromProjectRow
}
