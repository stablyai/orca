import { killAllProcessesForWorktree, type WorktreeTeardownRuntime } from './lazy-worktree-teardown'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { teardownStops } from './owned-session-teardown-policy'

export type FolderWorkspacePtyTeardownDeps = {
  requirePhysicalStop?: boolean
  allowUnverifiedStop?: boolean
  runtime: WorktreeTeardownRuntime
  getLocalProvider: () => IPtyProvider | null
  onPtyStopped: ((ptyId: string) => void) | null
}

/** Only metadata-only removal can ignore teardown failures. */
export async function teardownFolderWorkspacePtys(
  deps: FolderWorkspacePtyTeardownDeps,
  worktreeId: string,
  connectionId: string | null
): Promise<void> {
  const ptyProvider = deps.getLocalProvider()
  if (!ptyProvider) {
    if (deps.requirePhysicalStop && !deps.allowUnverifiedStop) {
      throw new Error('Cannot verify that workspace terminals have stopped.')
    }
    return
  }
  await killAllProcessesForWorktree(worktreeId, {
    runtime: deps.runtime,
    requirePhysicalStop: deps.requirePhysicalStop,
    allowUnverifiedStop: deps.allowUnverifiedStop,
    resolvedWorktreeId: worktreeId,
    ...(connectionId ? { resolvedConnectionId: connectionId } : {}),
    localProvider: ptyProvider,
    onPtyStopped: deps.onPtyStopped ?? undefined,
    // PTY sweeps miss structured chats; close them too before forgetting the workspace.
    closeStructuredSessions: teardownStops('folder-removal', 'structured-chat'),
    ...(connectionId ? { includeProviderInventory: false, includeLocalRegistry: false } : {})
  }).catch((error) => {
    if (deps.requirePhysicalStop) {
      throw error
    }
    console.warn(`[worktree-teardown] failed for ${worktreeId}:`, error)
  })
}
