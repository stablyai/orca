import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { wakeFolderRepoGitUpgradeWatch } from './folder-repo-git-upgrade-wake'

export type RemoteConfigStamp = { path: string; signature: string }

type WatchedConfig = RemoteConfigStamp & { retryAfter?: number }

export const missingRemoteConfigs = new Map<string, WatchedConfig>()

export function isConfigWatchPaused(config: WatchedConfig | undefined): boolean {
  return config?.retryAfter !== undefined && config.retryAfter > Date.now()
}

export function pauseMissingRemoteConfig(key: string): ((retryAfter?: number) => void) | undefined {
  const previous = missingRemoteConfigs.get(key)
  if (!previous) {
    return
  }
  // Replace the entry so a stat already in flight cannot restart this probe.
  const pending = { ...previous, retryAfter: Infinity }
  missingRemoteConfigs.set(key, pending)
  return (retryAfter = 0) => {
    pending.retryAfter = retryAfter
  }
}

export function getRepoLocationKey(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.path}`
}

export function rememberMissingRemoteConfig(key: string, stamp: RemoteConfigStamp): void {
  const first = !missingRemoteConfigs.size
  missingRemoteConfigs.set(key, stamp)
  // A persisted null produces no repo change notification to wake the idle poller.
  if (first) {
    wakeFolderRepoGitUpgradeWatch()
  }
}
