import type { WorktreeBaseWatchTarget } from '../creation/worktree-base-directory-event-filter'
import type {
  WorktreeBasePollEvent,
  WorktreeBaseSubscription,
  WorktreePollerWindowVisibility
} from '../creation/worktree-base-directory-poller'
import { startGitCommonNarrowWatch } from './worktree-git-common-narrow-watch'
import { startGitCommonPrimaryWatch } from './worktree-git-common-primary-watch'
import { startGitCommonPolling } from './worktree-git-common-polling'

// Supported desktops use isolated native metadata watches; upstream refs use bounded stats and other platforms poll.

const NARROW_WATCH_PLATFORMS: Partial<Record<NodeJS.Platform, true>> = {
  darwin: true,
  linux: true,
  win32: true
}

function supportsNarrowWatch(platform: NodeJS.Platform): boolean {
  return NARROW_WATCH_PLATFORMS[platform] === true
}

export async function startGitCommonWatch(
  target: WorktreeBaseWatchTarget,
  onEvents: (events: WorktreeBasePollEvent[]) => void,
  pollIntervalMs: number,
  platform: NodeJS.Platform,
  visibility: WorktreePollerWindowVisibility,
  onFullScan?: () => void,
  getStatusRefPaths: () => readonly string[] = () => [],
  onWatchError?: (error: Error) => void,
  onOverflow?: () => void,
  // Membership is replaced on watcher sync; read it live.
  getRepos: () => ReadonlyMap<string, unknown> = () => target.repos,
  consumerId?: () => number | null
): Promise<WorktreeBaseSubscription> {
  if (supportsNarrowWatch(platform)) {
    const [narrowWatch, primaryWatch] = await Promise.all([
      startGitCommonNarrowWatch(
        target,
        onEvents,
        pollIntervalMs,
        platform,
        visibility,
        onFullScan,
        onWatchError,
        onOverflow,
        getRepos,
        consumerId
      ),
      startGitCommonPrimaryWatch(
        target.path,
        getStatusRefPaths,
        onEvents,
        pollIntervalMs,
        visibility,
        onFullScan,
        onWatchError
      )
    ])
    return {
      syncRepos: () => narrowWatch.syncRepos(),
      unsubscribe: async () => {
        await Promise.all([narrowWatch.unsubscribe(), primaryWatch.unsubscribe()])
      }
    }
  }
  return startGitCommonPolling(
    target.path,
    onEvents,
    pollIntervalMs,
    visibility,
    onFullScan,
    true,
    getStatusRefPaths
  )
}
