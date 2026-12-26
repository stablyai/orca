import { formatAmbiguousCwdParentMessage } from '../lineage/runtime-worktree-lineage-resolution'
import { handleWorktreeCreateLineageError } from '../lineage/runtime-lineage-error'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { LocalProjectGhExecOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type {
  WorktreeLineageInput,
  WorktreeLineageResolution
} from '../lineage/runtime-worktree-lineage-resolution'
import type { recordCreatedWorktreeLineage } from '../lineage/runtime-worktree-lineage-recording'
import type { RuntimeRepoSelector } from '../catalog/runtime-repo-selector'
import type { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import type { RuntimeWorktreeLifecycleEvent } from '../lifecycle/worktree-lifecycle-event'

export type ManagedWorktreeCreationHost = {
  requireStore(): RuntimeStore
  resolveRepo(selector: RuntimeRepoSelector): Promise<Repo>
  getLifecycle(): Pick<WorkspaceLifecycleQueue, 'openCreate'> | null | undefined
  lineage: {
    resolve(input?: WorktreeLineageInput, childRepo?: Repo): Promise<WorktreeLineageResolution>
    record(
      worktree: Pick<Worktree, 'id' | 'instanceId'>,
      resolution: WorktreeLineageResolution
    ): ReturnType<typeof recordCreatedWorktreeLineage>
  }
  /** Places the new workspace among the windows before its terminals bind. */
  noteWorkspaceCreated(worktree: Worktree): Promise<void>
  /** A window or a PTY host can show setup in a terminal; otherwise it runs in-process. */
  canShowSetupTerminal(): boolean
  gitOptions: {
    local(repo: Repo): LocalProjectGhExecOptions | undefined
    hostedReview(repo: Repo): { localGitExecOptions: LocalProjectGhExecOptions } | undefined
  }
  changes: {
    invalidateWorktrees(): void
    invalidateScan(repoId: string): void
    notifyWorktrees(repoId: string): void
    emitLifecycle(event: RuntimeWorktreeLifecycleEvent): void
  }
}

export function resolveCreationLineage(
  host: ManagedWorktreeCreationHost,
  repo: Repo,
  lineageInput: WorktreeLineageInput | undefined,
  args: RuntimeManagedWorktreeCreateArgs
) {
  return host.lineage.resolve(lineageInput, repo).catch((error: unknown) =>
    handleWorktreeCreateLineageError(error, lineageInput, {
      rootOnlyFolder: false,
      ambiguousCwdMessage: formatAmbiguousCwdParentMessage(
        args.startupAgent ?? args.createdWithAgent
      )
    })
  )
}
