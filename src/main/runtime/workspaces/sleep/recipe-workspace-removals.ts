import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { RecipeEnvironmentDescription } from '#shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import type {
  RecipeWorkspaceRemoval,
  RecipeWorkspaceRemoveParams
} from '../../../ephemeral-vm/workspace-removal'
import { getRuntimeWorktreeRemovalOptionsKey } from '../catalog/runtime-worktree-selection'
import {
  deleteLostContact,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../lifecycle/workspace-lifecycle-commands'
import type { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import type { WorkspaceSleepCoordinator } from './workspace-sleep-runtime'

type RecipeEnvironments = ReadonlyMap<string, RecipeEnvironmentDescription>

/** What the host that provisions recipe VMs answers for their workspaces. */
export type RecipeWorkspaceRemovalHooks = {
  owns(params: RecipeWorkspaceRemoveParams): boolean
  trackRelayed(environmentId: string, sshTargetId?: string): (reply: unknown) => void
  remove(params: RecipeWorkspaceRemoveParams): Promise<RecipeWorkspaceRemoval>
  describe(hostId: string): RecipeEnvironments | Promise<RecipeEnvironments>
}

/** Removes workspaces that run in a recipe VM; without hooks this host provisions none. */
export class RecipeWorkspaceRemovals {
  private hooks: RecipeWorkspaceRemovalHooks | null = null

  constructor(
    private readonly lifecycle: WorkspaceLifecycleQueue | null,
    private readonly sleep: () => WorkspaceSleepCoordinator
  ) {}

  setHooks(hooks: RecipeWorkspaceRemovalHooks): void {
    this.hooks = hooks
  }

  owns(params: RecipeWorkspaceRemoveParams): boolean {
    return this.hooks?.owns(params) ?? false
  }

  trackRelayed(
    environmentId: string,
    sshTargetId?: string
  ): ((reply: unknown) => void) | undefined {
    return this.hooks?.trackRelayed(environmentId, sshTargetId)
  }

  remove(params: RecipeWorkspaceRemoveParams): Promise<RecipeWorkspaceRemoval> {
    if (!this.hooks) {
      throw new Error('This Orca host cannot remove recipe workspaces.')
    }
    return this.hooks.remove(params)
  }

  describe(hostId: string): RecipeEnvironments | Promise<RecipeEnvironments> {
    return this.hooks?.describe(hostId) ?? new Map()
  }

  /** A lifecycle delete: it cancels queued sleeps and waits for a running one, and `destroyVm` then
   *  orders the VM's destroy behind any wake or suspend still running. */
  removeVm<T>(
    worktreeId: string,
    hostId: string,
    options: {
      force: boolean
      runHooks: boolean
      allowFailedArchiveHook: boolean
      keepCompanionChanges: boolean
    },
    remove: (destroyVm: <D>(destroy: () => Promise<D>) => Promise<D>) => Promise<T>
  ): Promise<T> {
    const host = parseExecutionHostId(hostId)
    if (!host) {
      throw new Error('Recipe workspace removal needs a host-qualified workspace.')
    }
    return runWorkspaceLifecycleCommand(
      this.lifecycle,
      workspaceLifecycleKey(host.id, worktreeId),
      {
        kind: 'delete',
        lostContact: deleteLostContact,
        run: () => remove((destroy) => this.sleep().destroyVm(worktreeId, destroy)),
        delete: {
          key: getRuntimeWorktreeRemovalOptionsKey({
            force: options.force,
            runHooks: options.runHooks,
            allowUnverifiedPtyStop: options.force,
            allowFailedArchiveHook: options.allowFailedArchiveHook,
            keepCompanionChanges: options.keepCompanionChanges
          }),
          force: options.force,
          label: worktreeId
        }
      }
    )
  }
}
