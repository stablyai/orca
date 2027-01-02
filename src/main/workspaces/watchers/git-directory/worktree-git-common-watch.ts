import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorktreeBaseWatchTarget } from '../base-directory/worktree-base-directory-event-filter'
import type {
  WorktreeBasePollEvent,
  WorktreeBaseSubscription,
  WorktreePollerWindowVisibility
} from '../base-directory/worktree-base-directory-poller'
import { isOnNetworkVolume } from './worktree-git-common-network-volume'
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

async function hasReftableStore(commonDirPath: string): Promise<boolean> {
  try {
    return (await stat(join(commonDirPath, 'reftable'))).isDirectory()
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

type GitCommonWatchOptions = {
  target: WorktreeBaseWatchTarget
  onEvents: (events: WorktreeBasePollEvent[]) => void
  pollIntervalMs: number
  platform: NodeJS.Platform
  visibility: WorktreePollerWindowVisibility
  onFullScan?: () => void
  getStatusRefPaths?: () => readonly string[]
  onWatchError?: (error: Error) => void
  onOverflow?: () => void
  // Membership is replaced on watcher sync; read it live.
  getRepos?: () => ReadonlyMap<string, unknown>
}

export async function startGitCommonWatch({
  target,
  onEvents,
  pollIntervalMs,
  platform,
  visibility,
  onFullScan,
  getStatusRefPaths = () => [],
  onWatchError,
  onOverflow,
  getRepos = () => target.repos
}: GitCommonWatchOptions): Promise<WorktreeBaseSubscription> {
  if (supportsNarrowWatch(platform)) {
    const [narrowWatch, primaryWatch, networkVolume, reftable] = await Promise.all([
      startGitCommonNarrowWatch(
        target,
        onEvents,
        pollIntervalMs,
        platform,
        visibility,
        onFullScan,
        onWatchError,
        onOverflow,
        getRepos
      ),
      startGitCommonPrimaryWatch(
        target.path,
        getStatusRefPaths,
        onEvents,
        pollIntervalMs,
        visibility,
        onFullScan,
        onWatchError
      ),
      isOnNetworkVolume(target.path, platform),
      hasReftableStore(target.path)
    ])
    return {
      syncRepos: () => narrowWatch.syncRepos(),
      isNativeLive: () =>
        !networkVolume &&
        !reftable &&
        (narrowWatch.isNativeLive?.() ?? false) &&
        (primaryWatch.isNativeLive?.() ?? false),
      nativeLiveGeneration: () =>
        !networkVolume && !reftable && primaryWatch.isNativeLive?.() === true
          ? (narrowWatch.nativeLiveGeneration?.() ?? null)
          : null,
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
