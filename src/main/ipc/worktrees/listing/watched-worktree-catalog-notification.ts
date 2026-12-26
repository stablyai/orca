import {
  broadcastToFullWindowsOrFallback,
  type BroadcastableWindow
} from '../../../host/full-window-broadcast-port'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { WorkspaceChangeNotices } from '../../../runtime/workspaces/catalog/workspace-change-notices'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'

type WorktreeCatalogRemoteClientNotifier = Pick<
  OrcaRuntimeService,
  'enrichMissingRepoGitRemoteIdentities'
> & {
  readonly workspaceChanges: Pick<
    WorkspaceChangeNotices,
    | 'notifyWorktreeCatalogChangedForRemoteClients'
    | 'notifyWorktreeHeadsPatchedForRemoteClients'
    | 'notifyGitStatusChangedForRemoteClients'
  >
}

let remoteClientNotifier: WorktreeCatalogRemoteClientNotifier | null = null

export function setWorktreeCatalogRemoteClientNotifier(
  notifier: WorktreeCatalogRemoteClientNotifier | null
): void {
  remoteClientNotifier = notifier
}

export function notifyWatchedWorktreeCatalogChanged(
  mainWindow: BroadcastableWindow | null,
  repoId: string
): void {
  notifyWorktreesChanged(mainWindow, repoId)
  notifyRemoteClientsOfWatchedCatalogChange(repoId)
}

/** Every invalidator already ran after the change; the renderer and remote clients still refetch. */
export function notifyWatchedWorktreeCatalogSettled(
  mainWindow: BroadcastableWindow | null,
  repoId: string
): void {
  if (mainWindow) {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('worktrees:changed', { repoId })
    }
  } else {
    broadcastToFullWindowsOrFallback(null, 'worktrees:changed', { repoId })
  }
  notifyWatchedWorktreeHeadsPatched(repoId)
}

/** Listed heads moved without structure: stale owners must rescan, but the local renderer patches its rows. */
export function notifyWatchedWorktreeHeadsMoved(repoId: string): void {
  runWorktreeChangeInvalidators(repoId)
  notifyRemoteClientsOfWatchedCatalogChange(repoId)
}

/** Notify remote clients after spawn-free head reads patched the cached catalog in place. */
export function notifyWatchedWorktreeHeadsPatched(repoId: string): void {
  try {
    remoteClientNotifier?.workspaceChanges.notifyWorktreeHeadsPatchedForRemoteClients(repoId)
  } catch (error) {
    console.error('[worktrees] failed to notify remote clients of patched worktree heads', error)
  }
}

function notifyRemoteClientsOfWatchedCatalogChange(repoId: string): void {
  try {
    remoteClientNotifier?.workspaceChanges.notifyWorktreeCatalogChangedForRemoteClients(repoId)
  } catch (error) {
    // Remote fanout failure must not block host renderer refresh.
    console.error('[worktrees] failed to notify remote clients of watched catalog change', error)
  }
}

export function notifyGitStatusChangedForRemoteClients(
  repoId: string,
  worktreePaths: readonly string[] | null
): void {
  try {
    remoteClientNotifier?.workspaceChanges.notifyGitStatusChangedForRemoteClients(
      repoId,
      worktreePaths
    )
  } catch (error) {
    console.error('[worktrees] failed to notify remote clients of git status change', error)
  }
}

/** A project's shared Git config may have changed, for example by `git remote add`. */
export function recheckWatchedRepoGitRemote(repoId: string): void {
  try {
    remoteClientNotifier?.enrichMissingRepoGitRemoteIdentities(repoId)
  } catch (error) {
    console.error('[worktrees] failed to re-check a project for a new Git remote', error)
  }
}
