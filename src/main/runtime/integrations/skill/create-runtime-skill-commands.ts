import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { RuntimeCommandsDeps } from '../../construction/runtime-commands-contract'
import { LazyRuntimeSkillCommands } from './lazy-runtime-skill-commands'

export function createRuntimeSkillCommands({
  host,
  catalog
}: Pick<RuntimeCommandsDeps, 'host' | 'catalog'>): LazyRuntimeSkillCommands {
  return new LazyRuntimeSkillCommands({
    getRuntimeId: () => host.runtimeId,
    getUserDataPath: () => getAppEnvironment().getPath('userData'),
    isPackaged: () => getAppEnvironment().isPackaged(),
    getSettings: () => host.store?.getSettings?.() ?? {},
    listRepos: () => catalog.listRepos(),
    listFolderWorkspaces: () =>
      (host.store?.getFolderWorkspaces?.() ?? []).map((workspace) => ({
        id: workspace.id,
        folderPath: workspace.folderPath,
        connectionId: workspace.connectionId,
        executionHostId: workspace.executionHostId
      })),
    listResolvedWorktrees: () => catalog.listResolvedWorktrees(),
    showManagedWorktree: (selector) => catalog.showManagedWorktree(selector),
    resolveProjectRuntimeForWorktree: (worktreeId) =>
      catalog.resolveProjectRuntimeForWorktree(worktreeId),
    getClaudeConfigDirectory: (target) => host.accounts.getClaudeConfigDirectory(target),
    skillTransactionRecovery: (host.inputs.skillTransactionRecovery ?? Promise.resolve()).catch(
      (error) => {
        console.warn('[skills] startup transaction recovery failed:', error)
      }
    )
  })
}
