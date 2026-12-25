import { OrcaRuntimeWithPtyController } from '../terminal/lifecycle/orca-runtime-pty-controller'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  RuntimePerforceCommands,
  installRuntimePerforceCommandSurface,
  type RuntimePerforceCommandSurface
} from '../runtime-perforce-commands'
import { RuntimePerforceCopyCommands } from '../runtime-perforce-copy-commands'

// Why a layer: runtime-client-state.ts is upstream's and sits at the max-lines limit, so the
// Perforce command surface is installed one layer below it.
export abstract class OrcaRuntimeWithPerforceCommands
  extends OrcaRuntimeWithPtyController
  implements RuntimePerforceCommandSurface
{
  // Installed by the constructor through installRuntimePerforceCommandSurface.
  declare runPerforceOperation: RuntimePerforceCommandSurface['runPerforceOperation']
  declare generatePerforceDescription: RuntimePerforceCommandSurface['generatePerforceDescription']
  declare runPerforceCopyOperation: RuntimePerforceCommandSurface['runPerforceCopyOperation']
  declare runPerforceCopyOperationOnRepo: RuntimePerforceCommandSurface['runPerforceCopyOperationOnRepo']

  protected abstract stopPtysForDestructiveWorktreeRemoval(
    worktreeId: string,
    options?: { connectionId?: string; allowUnverifiedStop?: boolean }
  ): Promise<void>

  // Why abstract: the copy commands stop PTYs and purge rows through methods later layers own.
  protected abstract purgeRemovedWorktree(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): Promise<void>

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithPtyController>) {
    super(...args)
    installRuntimePerforceCommandSurface(this, {
      workspaces: new RuntimePerforceCommands({
        resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
        getRuntimeSettings: () => this.store?.getSettings?.() ?? {},
        getCommitMessageAgentEnvironment: () => this.accounts.getCommitMessageAgentEnvironment()
      }),
      copies: new RuntimePerforceCopyCommands({
        resolveRepo: (selector) => this.resolveRepoSelector(selector),
        getStore: () => this.requireStore(),
        getRuntimeSettings: () => this.store?.getSettings?.() ?? {},
        acquireFileWatcherRemoval: (...args) => this.acquireFileWatcherRemoval(...args),
        stopWorkspaceTerminals: (...args) => this.stopPtysForDestructiveWorktreeRemoval(...args),
        forgetWorktree: (...args) => this.purgeRemovedWorktree(this.requireStore(), ...args),
        worktreesChanged: (repoId) => {
          this.invalidateWorktreeScanCacheForRepo(repoId)
          this.notifyWorktreesChanged(repoId)
        },
        reposChanged: () => this.notifyReposChanged()
      })
    })
  }
}
