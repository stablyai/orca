import type { RightSidebarExplorerView } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { isMacProtectedWatchRoot } from '@/app-shell/platform/passive-macos-app-data-access'

export function getVisibleFileExplorerWorktreePath({
  explorerView,
  rightSidebarOpen,
  worktreePath
}: {
  explorerView: RightSidebarExplorerView
  rightSidebarOpen: boolean
  worktreePath: string | null
}): string | null {
  // Contents search leaves Files mounted; suppress hidden tree loads and macOS app-data probes.
  return rightSidebarOpen && explorerView === 'files' ? worktreePath : null
}

/** The watch keeps listening through a search, except on a local macOS app-data store root. */
export function getListeningFileExplorerWorktreePath({
  rightSidebarOpen,
  worktreePath,
  searchActive,
  isLocalHost
}: {
  rightSidebarOpen: boolean
  worktreePath: string | null
  searchActive: boolean
  isLocalHost: boolean
}): string | null {
  return rightSidebarOpen && !(searchActive && isMacProtectedWatchRoot(worktreePath, isLocalHost))
    ? worktreePath
    : null
}

export type FileExplorerResetDecision =
  | { kind: 'workspace'; firstLoad: boolean }
  | { kind: 'policy' }
  | { kind: 'none' }

/** One reset per change: a workspace switch that also flips the folder-link policy resets once. */
export function decideFileExplorerReset(
  last: { workspace: string | null; owner: string | null },
  next: { workspace: string; owner: string }
): FileExplorerResetDecision {
  if (next.workspace !== last.workspace) {
    return { kind: 'workspace', firstLoad: last.workspace === null }
  }
  if (next.owner !== last.owner) {
    return { kind: 'policy' }
  }
  return { kind: 'none' }
}
