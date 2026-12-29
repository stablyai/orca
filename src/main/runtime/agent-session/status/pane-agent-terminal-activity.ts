import { WindowlessTerminalActivity } from '../../terminal/stop/windowless-terminal-activity'
import type { PaneAgentsDeps } from './pane-agents-contract'

/** Marks a workspace active for its terminals' agents while no window is there to do it. */
export function createTerminalActivity({ window, host, records, catalog, events }: PaneAgentsDeps) {
  return new WindowlessTerminalActivity({
    getStore: () => host.store,
    getAuthoritativeWindowId: () => window.authoritativeWindowId,
    getLivePty: (handle) => records.getLivePtyForHandle(handle),
    isOwnerPtyId: (ptyId) => records.isOwnerPtyId(ptyId),
    notifyFolderWorkspaceChanged: () => events.notifyFolderWorkspaceChanged(),
    invalidateResolvedWorktrees: () => catalog.invalidateResolvedWorktreeCache(),
    notifyWorktreesChanged: (repoId, options) => events.notifyWorktreesChanged(repoId, options)
  })
}
