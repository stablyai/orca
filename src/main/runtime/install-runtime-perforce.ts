import type { OrcaRuntimeService } from './orca-runtime'
import type { RuntimeParts } from './parts/runtime-part-list'
import {
  RuntimePerforceCommands,
  installRuntimePerforceCommandSurface
} from './runtime-perforce-commands'
import { RuntimePerforceCopyCommands } from './runtime-perforce-copy-commands'
import { installPerforceCopySelectorAdoption } from './workspaces/perforce-copy-selector-adoption'

/** Gives the service the Perforce workspace and copy commands, and lets selectors adopt new copies. */
export function installRuntimePerforce(service: OrcaRuntimeService, parts: RuntimeParts): void {
  const { host, catalog, commands, stops, workspaceRemoval, events } = parts
  const getRuntimeSettings = () => host.store?.getSettings?.() ?? {}
  installRuntimePerforceCommandSurface(service, {
    workspaces: new RuntimePerforceCommands({
      resolveRuntimeFileTarget: (selector) => commands.resolveRuntimeFileTarget(selector),
      getRuntimeSettings,
      getCommitMessageAgentEnvironment: () => host.accounts.getCommitMessageAgentEnvironment()
    }),
    copies: new RuntimePerforceCopyCommands({
      resolveRepo: (selector) => catalog.resolveRepoSelector(selector),
      getStore: () => host.requireStore(),
      getRuntimeSettings,
      acquireFileWatcherRemoval: (...args) => commands.acquireFileWatcherRemoval(...args),
      stopWorkspaceTerminals: (...args) => stops.removalPtys.stop(...args),
      forgetWorktree: (...args) =>
        workspaceRemoval.purgeRemovedWorktree(host.requireStore(), ...args),
      worktreesChanged: (repoId) => {
        catalog.invalidateWorktreeScanCacheForRepo(repoId)
        events.notifyWorktreesChanged(repoId)
      },
      reposChanged: () => events.notifyReposChanged()
    })
  })
  installPerforceCopySelectorAdoption(catalog, () => host.store?.getRepos() ?? [], service)
}
