import {
  isMainWindowVisible,
  onMainWindowBecameVisible,
  onMainWindowFocused,
  onMainWindowHidden
} from '../../../window/visibility/main-window-visibility'
import type {
  WorktreeBaseRepoWatchConfig,
  WorktreeBaseWatchTarget
} from './worktree-base-directory-event-filter'
import { startBasePoller } from './worktree-base-directory-marker-poller'
import { startGitCommonWatch } from '../git-directory/worktree-git-common-watch'
import { WORKTREE_BASE_POLL_INTERVAL_MS } from '../../catalog/worktree-base-poll-interval'

export type WorktreeBasePollEvent = {
  type: 'create' | 'update' | 'delete'
  path: string
  /** Synthetic resync covering a watch transition or gap; never an own-create echo. */
  resync?: boolean
}

export type WorktreeBaseSubscription = {
  unsubscribe: () => Promise<void>
  /** Membership changed on watcher sync; owners that route by repo id re-read it. */
  syncRepos?: () => void
  /** True while a native admin-dir watch covers this target without polling fallback. */
  isNativeLive?: () => boolean
  /** Monotonic generation of the active native subscription, or null when not natively live. */
  nativeLiveGeneration?: () => number | null
}

export type WorktreePollerWindowVisibility = {
  isWindowVisible: () => boolean
  onWindowBecameVisible: (listener: () => void) => () => void
  /** Main window focus; pollers that back up a watcher re-check when the user comes back. */
  onWindowFocused?: (listener: () => void) => () => void
  /** Main window hide/minimize; lets a slow poller tell how long the window was hidden. */
  onWindowHidden?: (listener: () => void) => () => void
}

type WorktreePollerWindow = {
  isDestroyed: () => boolean
  isVisible?: () => boolean
  isMinimized?: () => boolean
}

const alwaysVisible: WorktreePollerWindowVisibility = {
  isWindowVisible: () => true,
  onWindowBecameVisible: () => () => {}
}

export function createWorktreePollerWindowVisibility(
  getWindow: () => WorktreePollerWindow | null
): WorktreePollerWindowVisibility {
  // Never-shown or absent windows lack a future reveal signal; park only previously visible windows now hidden.
  let hasBeenVisible = false
  return {
    isWindowVisible: () => {
      const window = getWindow()
      if (window === null || window.isDestroyed()) {
        return true
      }
      if (isMainWindowVisible(window)) {
        hasBeenVisible = true
        return true
      }
      return !hasBeenVisible
    },
    onWindowBecameVisible: onMainWindowBecameVisible,
    onWindowFocused: onMainWindowFocused,
    onWindowHidden: onMainWindowHidden
  }
}

export type WorktreeBasePollerOptions = {
  pollIntervalMs?: number
  platform?: NodeJS.Platform
  visibility?: WorktreePollerWindowVisibility
  getGitStatusRefPaths?: () => readonly string[]
  onWatchError?: (error: Error) => void
  /** Called when the watcher child dropped an event batch (git-common narrow watch only). */
  onOverflow?: () => void
  /** Test hook: called whenever a full snapshot scan runs (vs. a gated skip). */
  onFullScan?: () => void
  /** Test hook: called before a pending `.git` marker stat. */
  onPendingMarkerProbe?: (path: string) => void
  /** Test hook: awaited with the tick after a full scan's listings, to land a racing write. */
  onSnapshotTaken?: (tick: number) => void | Promise<void>
  /** Test hook: overrides the fast-probe window. */
  pendingMarkerMaxTicks?: number
}

export { WORKTREE_BASE_POLL_INTERVAL_MS }

/** Resolve after the shallow baseline snapshot or native subscription is established. */
export async function startWorktreeBaseDirectoryPoller(
  target: WorktreeBaseWatchTarget,
  getRepos: () => ReadonlyMap<string, WorktreeBaseRepoWatchConfig>,
  onEvents: (events: WorktreeBasePollEvent[]) => void,
  options: WorktreeBasePollerOptions = {}
): Promise<WorktreeBaseSubscription> {
  const pollIntervalMs = options.pollIntervalMs ?? WORKTREE_BASE_POLL_INTERVAL_MS
  const platform = options.platform ?? process.platform
  const visibility = options.visibility ?? alwaysVisible
  if (target.kind === 'git-common') {
    return startGitCommonWatch({
      target,
      onEvents,
      pollIntervalMs,
      platform,
      visibility,
      onFullScan: options.onFullScan,
      getStatusRefPaths: options.getGitStatusRefPaths,
      onWatchError: options.onWatchError,
      onOverflow: options.onOverflow,
      getRepos
    })
  }
  return startBasePoller(target, getRepos, onEvents, pollIntervalMs, visibility, options)
}
