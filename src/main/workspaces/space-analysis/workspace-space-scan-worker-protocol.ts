import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../../../shared/workspace-disk-space/workspace-space-types'

export type WorkspaceSpaceScanWorkerRequest = { id: number } & (
  | { kind: 'scan'; repo: Repo; worktree: Worktree; scannedAt: number; duOutput: string | null }
  | { kind: 'measure-reclaimable'; path: string; windowsInventory?: string }
)

export type WorkspaceSpaceScanWorkerResponse =
  | { id: number; ok: true; row: WorkspaceSpaceWorktree }
  | { id: number; ok: true; sizeBytes: number | undefined }
  | { id: number; ok: false; error: string }
