import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { requireReachableGitRoute } from '../../providers/execution-host-provider-dispatch'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'

/** Only for rows from this process's Store: runtime stamps address files registered here. */
export function getStoredRepoExecutionHostId(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): ExecutionHostId {
  const hostId = getRepoExecutionHostId(repo)
  return getSshTargetIdForExecutionHost(hostId) ? hostId : LOCAL_EXECUTION_HOST_ID
}

/** Store rows: a runtime stamp without SSH names files here; nested/explicit SSH stays unavailable. */
export function getStoredRepoRoutingExecutionHostId(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): ExecutionHostId {
  const hostId = getRepoExecutionHostId(repo)
  return parseExecutionHostId(hostId)?.kind === 'runtime' && !getRepoSshConnectionId(repo)
    ? LOCAL_EXECUTION_HOST_ID
    : hostId
}

/** Store rows measured by this host's scan: catalog-local rows plus runtime stamps with no SSH. */
export function isStoredRepoHostOwnedForSpaceScan(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): boolean {
  return (
    normalizeHostPart(repo.connectionId) === null &&
    getStoredRepoRoutingExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
}

/** Store rows may carry runtime stamps for local files; connectionIds still require SSH. */
export function requireRepoLocalGitRoute(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): ReturnType<typeof requireReachableGitRoute> {
  const route = requireReachableGitRoute(getStoredRepoExecutionHostId(repo))
  const staleConnectionId = normalizeHostPart(repo.connectionId)
  if (staleConnectionId) {
    throw new SshHostNotServedError(staleConnectionId)
  }
  return route
}
