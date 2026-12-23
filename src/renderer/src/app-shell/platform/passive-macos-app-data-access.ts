import type {
  ActiveRightSidebarTab,
  RightSidebarExplorerView
} from '../../../../shared/ui-chrome/ui-chrome-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

const MAC_APP_DATA_SEGMENT_RE = /(^|\/)Library\/(Containers|Group Containers)\//
// Store roots too, case-insensitive for APFS; the native exclusions only cover strict descendants.
const MAC_PROTECTED_WATCH_ROOT_RE = /(^|\/)Library\/(Containers|Group Containers)(\/|$)/i

function getUserAgent(userAgent?: string): string {
  if (userAgent !== undefined) {
    return userAgent
  }
  return typeof navigator === 'undefined' ? '' : navigator.userAgent
}

export function isMacAppDataPath(path: string | null | undefined, userAgent?: string): boolean {
  if (!path || !getUserAgent(userAgent).includes('Mac')) {
    return false
  }
  return MAC_APP_DATA_SEGMENT_RE.test(path.replace(/\\/g, '/'))
}

/** Watching a local macOS app-data store can prompt for other apps' data, so search must not keep it. */
export function isMacProtectedWatchRoot(
  path: string | null | undefined,
  isLocalHost: boolean,
  userAgent?: string
): boolean {
  if (!path || !isLocalHost || !getUserAgent(userAgent).includes('Mac')) {
    return false
  }
  return MAC_PROTECTED_WATCH_ROOT_RE.test(path.replace(/\\/g, '/'))
}

export type ActiveGitStatusPollingArgs = {
  activeWorktreeId: string | null
  worktreePath: string | null
  rightSidebarOpen: boolean
  rightSidebarTab: ActiveRightSidebarTab
  rightSidebarSecondaryTab?: ActiveRightSidebarTab | null
  rightSidebarExplorerView?: RightSidebarExplorerView
  openFiles?: OpenFile[]
  userAgent?: string
}

export function hasInteractiveActiveGitStatusConsumer(args: ActiveGitStatusPollingArgs): boolean {
  if (!args.activeWorktreeId || !args.worktreePath) {
    return false
  }
  const tabConsumesGit = (tab: ActiveRightSidebarTab | null | undefined): boolean =>
    tab === 'source-control' ||
    (tab === 'explorer' && args.rightSidebarExplorerView !== 'search') ||
    tab === 'checks'
  return (
    (args.rightSidebarOpen &&
      (tabConsumesGit(args.rightSidebarTab) || tabConsumesGit(args.rightSidebarSecondaryTab))) ||
    (args.openFiles ?? []).some((file) => file.worktreeId === args.activeWorktreeId)
  )
}

export function shouldPollActiveGitStatus(args: ActiveGitStatusPollingArgs): boolean {
  if (!args.activeWorktreeId || !args.worktreePath) {
    return false
  }
  if (hasInteractiveActiveGitStatusConsumer(args)) {
    return true
  }
  // macOS app-container probes can request other-app data access; terminal-only switches must not trigger them passively.
  return !isMacAppDataPath(args.worktreePath, args.userAgent)
}
