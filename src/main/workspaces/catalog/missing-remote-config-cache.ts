import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { wakeFolderRepoGitUpgradeWatch } from './folder-repo-git-upgrade-wake'

export type RemoteConfigStamp = { path: string; signature: string }

export const missingRemoteConfigs = new Map<string, RemoteConfigStamp>()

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
