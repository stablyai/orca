import type { RuntimeCommandsDeps } from '../construction/runtime-commands-contract'
import { RuntimeWorkspaceFileTargetLookup } from './known-workspace-file-target'
import { RuntimeWorkspaceFileTargets } from './workspace-file-session-targets'

type FileTargetDeps = Pick<RuntimeCommandsDeps, 'host' | 'catalog'>

/** Finds the workspace and host that a selector's files and git live in. */
export function createWorkspaceFileTargets({
  host,
  catalog
}: FileTargetDeps): RuntimeWorkspaceFileTargets {
  return new RuntimeWorkspaceFileTargets({
    getStore: () => host.store,
    requireStore: () => host.requireStore(),
    resolveFolderScope: (selector, options) =>
      catalog.workspaceSelection.folderLaunchScope(selector, options),
    folderToWorktree: (folder) => catalog.folderWorkspaceToResolvedWorktree(folder),
    resolveFloatingPath: () => catalog.resolveFloatingWorkspacePath(),
    floatingToWorktree: (path) => catalog.floatingWorkspaceToResolvedWorktree(path),
    resolveGitWorktree: (selector, scopedReads, options) =>
      catalog.resolveGitWorktreeSelector(selector, undefined, scopedReads, options),
    peekListedWorktrees: (worktreeId) => {
      const snapshot = catalog.worktreeCatalog.isFresh() ? catalog.resolvedWorktrees.peek() : null
      return snapshot
        ? (catalog.resolvedWorktrees.matchById(snapshot.worktrees, worktreeId) ?? undefined)
        : undefined
    }
  })
}

/** Finds the known workspace that holds an absolute path. */
export function createKnownWorkspaceFileLookup({
  host,
  catalog
}: FileTargetDeps): RuntimeWorkspaceFileTargetLookup {
  return new RuntimeWorkspaceFileTargetLookup({
    getStore: () => host.store,
    listResolvedWorktrees: () => catalog.listResolvedWorktrees(),
    peekResolvedWorktrees: () => catalog.resolvedWorktrees.peek()?.worktrees,
    buildVisibilityMatchers: (...args) =>
      catalog.buildRuntimeVisibilitySourceMatchersByRepoId(...args),
    isWorktreeVisible: (...args) => catalog.isRuntimeWorktreeVisible(...args),
    resolveFolderWorkspaceConnectionId: (workspace) =>
      catalog.workspaceSelection.folderConnectionId(workspace),
    folderWorkspaceToResolvedWorktree: (workspace) =>
      catalog.folderWorkspaceToResolvedWorktree(workspace)
  })
}
