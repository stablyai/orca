import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeProjectGroupDependencies } from '../../repositories/runtime-project-group-contract'
import type {
  RemovalPtyStopOptions,
  RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import type { RuntimeWorktreeLifecycleEvent } from '../lifecycle/worktree-lifecycle-event'
import type { RemovalPtyStop } from './reply-before-caller-stop'
import type {
  WorkspaceRegistrationRemovalRuntime,
  WorkspaceRemovalRecords
} from './workspace-registration-removal'

export type ManagedWorktreeRemovalHost = {
  requireStore(): RuntimeStore
  resolveTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId
  ): Promise<RuntimeWorktreeRemovalTarget>
  assertNoLiveChildWorker(worktreeId: string, hostId?: ExecutionHostId): void
  /** Drops the host state of a worktree Git has let go of. */
  purge(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): Promise<void>
  ptyStopFor(worktreeId: string, options: RemovalPtyStopOptions): RemovalPtyStop
  /** What removing an orphaned or folder workspace works on. */
  registrations: WorkspaceRegistrationRemovalRuntime
  records: WorkspaceRemovalRecords
  fileWatchers: {
    acquireRemoval: RuntimeProjectGroupDependencies['acquireFileWatcherRemoval']
    closeForRemoval(path: string): Promise<void>
  }
  changes: {
    emitLifecycle(event: RuntimeWorktreeLifecycleEvent): void
    notifyWorktrees(repoId: string): void
    publishRemoval(repoId: string): void
  }
}
