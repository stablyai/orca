import type { DesktopCore } from './desktop-core'
import type { Store } from '../persistence/loading-store/store'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { startCodaSessionTitleWatcher } from '../coda/session-title-bridge'

/** Coda -> Orca: live renames from Coda's /rename extension update the workspace label. */
export function installCodaSessionTitleWatcher(core: DesktopCore, store: Store): void {
  core.uninstallCodaSessionTitleWatcher = startCodaSessionTitleWatcher({
    getProviderSessionSourceRowsForSessionId: (sessionId) =>
      agentHookServer.getProviderSessionSourceRowsForSessionId(sessionId),
    getWorktreeMeta: (worktreeId) => store.getWorktreeMeta(worktreeId),
    setWorktreeMeta: (target, meta) => store.setWorktreeMeta(target, meta),
    notifyWorktreesChanged: (repoId) => {
      // Readers must not serve the stale resolved-worktree snapshot for the new title.
      core.runtime?.invalidateResolvedWorktreeCache()
      // Metadata-only update: the full desktop path without Git-scan invalidation.
      core.runtime?.notifyWorktreesChanged(repoId, { invalidateGitScans: false })
    },
    getFolderWorkspace: (folderWorkspaceId) => store.getFolderWorkspace?.(folderWorkspaceId),
    updateFolderWorkspace: (folderWorkspaceId, meta) =>
      store.updateFolderWorkspace?.(folderWorkspaceId, meta),
    notifyFolderWorkspaceChanged: () => core.runtime?.notifyFolderWorkspaceChanged(),
    logger: { warn: (message, meta) => console.warn('[coda-title-bridge]', message, meta ?? '') }
  })
}
