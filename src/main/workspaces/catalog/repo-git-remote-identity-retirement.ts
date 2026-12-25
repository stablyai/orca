import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { getStoredRepoExecutionHostId } from '../execution-host/repo-execution-host'

type InFlightProbe = {
  controller: AbortController
  promise: Promise<boolean>
}

export const inFlightProbesByLocation = new Map<string, InFlightProbe>()
export const probeRetryAfterByLocation = new Map<string, number>()

function getRepoLocationKey(repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.path}`
}

function getRepoProbeHostId(repo: Repo) {
  const hostId = getStoredRepoExecutionHostId(repo)
  return hostId === LOCAL_EXECUTION_HOST_ID && getRepoSshConnectionId(repo) ? null : hostId
}

export function retireLocation(locationKey: string): void {
  probeRetryAfterByLocation.delete(locationKey)
  inFlightProbesByLocation.get(locationKey)?.controller.abort()
  inFlightProbesByLocation.delete(locationKey)
}

export function retireMissingIdentityAnswers(allRepos: Repo[], repoId: string): boolean {
  const missing = allRepos.filter(
    (repo) =>
      repo.id === repoId &&
      repo.kind !== 'folder' &&
      !repo.gitRemoteIdentity &&
      getRepoProbeHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  missing.map(getRepoLocationKey).forEach(retireLocation)
  return missing.length > 0
}

export function retireRemovedLocations(allRepos: Repo[]): void {
  const liveKeys = new Set(
    allRepos.filter((repo) => repo.kind !== 'folder').map(getRepoLocationKey)
  )
  for (const locationKey of [
    ...probeRetryAfterByLocation.keys(),
    ...inFlightProbesByLocation.keys()
  ]) {
    if (!liveKeys.has(locationKey)) {
      retireLocation(locationKey)
    }
  }
}
