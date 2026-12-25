import {
  broadcastToFullWindowsOrFallback,
  type BroadcastableWindow
} from '../../host/full-window-broadcast-port'
import type {
  GitStatusMetadataChangedEvent,
  WorktreeHeadIdentity
} from '../../../shared/worktree/types'
import { runWorktreeChangeInvalidators } from '../../workspaces/catalog/worktree-change-invalidators'

export function notifyWorktreesChanged(
  mainWindow: BroadcastableWindow | null,
  repoId: string
): void {
  // Invalidate before notifying so observer list requests see the changed catalog.
  runWorktreeChangeInvalidators(repoId)
  broadcastToFullWindowsOrFallback(mainWindow, 'worktrees:changed', { repoId })
}

export function notifyWorktreeGitStatusMetadataChanged(
  mainWindow: BroadcastableWindow | null,
  repoId: string,
  worktreePaths: readonly string[] | null = null
): void {
  // Index churn refreshes Source Control only; it must not mutate structural caches or runtime/mobile graphs.
  const payload: GitStatusMetadataChangedEvent = worktreePaths
    ? { repoId, worktreePaths: [...worktreePaths] }
    : { repoId }
  broadcastToFullWindowsOrFallback(mainWindow, 'worktrees:gitStatusMetadataChanged', payload)
}

export function notifyWorktreeHeadIdentitiesChanged(
  mainWindow: BroadcastableWindow | null,
  repoId: string,
  identities: WorktreeHeadIdentity[]
): void {
  // Background workspaces lack active status refresh; publish head moves through targeted events.
  broadcastToFullWindowsOrFallback(mainWindow, 'worktrees:headIdentitiesChanged', {
    repoId,
    identities
  })
}
