import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../../../shared/workspace-disk-space/workspace-space-types'
import type { ReclaimableWorkspaceTarget } from './workspace-reclaimable-bytes'

export type WorkspaceSpaceScanWorkerRequest =
  | { id: number; repo: Repo; worktree: Worktree; scannedAt: number; duOutput: string | null }
  | {
      id: number
      kind: 'reclaimable'
      targets: readonly ReclaimableWorkspaceTarget[]
      budgetMs: number
    }

export type WorkspaceSpaceScanWorkerResponse =
  | { id: number; ok: true; row: WorkspaceSpaceWorktree }
  | { id: number; ok: true; sizes: (number | null)[] }
  | { id: number; ok: false; error: string }
