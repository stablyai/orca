import type { Repo } from '../../../shared/repository/repo-types'
import type { ResolvedWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspaceRef } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { FolderMembershipIndex } from './workspace-cleanup-folder-membership'
import type { PairedFolderChildren } from './workspace-cleanup-paired-folder-children'
import type { WorkspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'
import type { WorkspaceCleanupGiteaReviews } from './workspace-cleanup-gitea-review'

export type WorkspaceCleanupWorkspace = {
  ref: WorkspaceCleanupWorkspaceRef
  repo: Repo
  policy: ResolvedWorkspaceCleanupPolicy
  input: WorkspaceCleanupEvaluationInput
  /** Recheck-owned answers also identify review-linked bot items during the final deletion guard. */
  giteaReviews?: WorkspaceCleanupGiteaReviews
  paneAgentStates: WorkspaceCleanupPaneAgentStates
  removing: boolean
  /** Its host identity; every workspace here is this host's. */
  identity: string
  /** The host identities of the worktrees its folder workspace lists, on any host. */
  folderSiblings: readonly string[]
  /** Local folder key (`folder:<id>`) when this workspace belongs to a folder on this host. */
  localFolderKey: string | null
  findPairedHeldFolders: FolderMembershipIndex['findPairedHeldFolders']
  readPairedFolderChildren: () => Promise<PairedFolderChildren>
}
