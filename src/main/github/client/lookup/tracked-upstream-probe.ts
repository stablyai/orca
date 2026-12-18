import { createGitReviewBranchSourceResolver } from '../../../../shared/git/remotes/git-review-branch-source'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../../git/command-runner/git-exec-options'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import {
  TRACKED_UPSTREAM_SNAPSHOT_CACHE_TTL_MS,
  getTrackedUpstreamRoute,
  parseRawTrackedUpstreamBranches,
  readTrackedUpstreamConfigSignature,
  type TrackedUpstreamBranch,
  type TrackedUpstreamRoute,
  type TrackedUpstreamSnapshotCacheEntry,
  type TrackedUpstreamSnapshotProbeResult
} from './tracked-upstream-cache'

export type TrackedUpstreamLocalGitOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

const EMPTY_UPSTREAMS_MAP = new Map<string, TrackedUpstreamBranch | null>()

export const TRACKED_UPSTREAM_ROUTE_CHANGED: TrackedUpstreamSnapshotProbeResult = {
  branchesExpiresAt: 0,
  resolverExpiresAt: 0,
  cacheable: false,
  coherent: false,
  probeFailed: true,
  upstreamsByBranchName: EMPTY_UPSTREAMS_MAP
}

export async function probeTrackedUpstreamSnapshot(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: TrackedUpstreamLocalGitOptions = {},
  reviewBranchName?: string,
  route: TrackedUpstreamRoute = getTrackedUpstreamRoute(repoPath, connectionId, localGitOptions),
  previous?: TrackedUpstreamSnapshotCacheEntry
): Promise<TrackedUpstreamSnapshotProbeResult> {
  let routeChanged = false
  const observeGitRuntime = (runsIn: string): void => {
    routeChanged ||= runsIn !== route.runsIn
  }
  const routeIsCurrent = (): boolean => {
    if (!routeChanged) {
      observeGitRuntime(getTrackedUpstreamRoute(repoPath, connectionId, localGitOptions).runsIn)
    }
    return !routeChanged
  }
  const startingGitConfigSignature = await readTrackedUpstreamConfigSignature(repoPath, route)
  if (!routeIsCurrent()) {
    return TRACKED_UPSTREAM_ROUTE_CHANGED
  }
  const gitOptions = {
    ...localGitOptions,
    observeGitRuntime,
    ...(process.platform === 'win32' ? { canStart: () => !routeChanged } : {})
  }
  const matching =
    startingGitConfigSignature && previous?.gitConfigSignature === startingGitConfigSignature
      ? previous
      : undefined
  const refs =
    reviewBranchName &&
    matching &&
    matching.branchesExpiresAt > Date.now() &&
    matching.rawUpstreamsByBranchName?.has(reviewBranchName)
      ? {
          rawUpstreamsByBranchName: matching.rawUpstreamsByBranchName,
          branchesExpiresAt: matching.branchesExpiresAt,
          probeFailed: false
        }
      : undefined
  let { probeFailed, rawUpstreamsByBranchName } =
    refs ?? (await probeRawTrackedUpstreamBranches(repoPath, connectionId, gitOptions))
  const resolver =
    !probeFailed && matching && matching.resolverExpiresAt > Date.now() ? matching : undefined
  let reviewSourceResolver = resolver?.reviewSourceResolver
  if (
    reviewBranchName &&
    !refs &&
    !rawUpstreamsByBranchName.has(reviewBranchName) &&
    !probeFailed
  ) {
    rawUpstreamsByBranchName.set(reviewBranchName, '')
  }
  if (reviewBranchName && !probeFailed && !routeChanged && !reviewSourceResolver) {
    try {
      requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
      reviewSourceResolver = await withRepositoryGitCause(
        repoPath,
        localGitOptions,
        { family: 'refs', reason: 'tracked-upstream', cache: 'miss' },
        () =>
          createGitReviewBranchSourceResolver((args) => {
            if (!routeIsCurrent()) {
              throw new Error('Git runtime changed during the review snapshot')
            }
            return gitExecFileAsync(args, { cwd: repoPath, ...gitOptions })
          })
      )
    } catch {
      probeFailed = true
    }
  }
  const endingGitConfigSignature = routeIsCurrent()
    ? await readTrackedUpstreamConfigSignature(repoPath, route)
    : undefined
  const torn = startingGitConfigSignature !== endingGitConfigSignature
  const now = Date.now()
  const freshUntil = now + TRACKED_UPSTREAM_SNAPSHOT_CACHE_TTL_MS
  const coherent =
    routeIsCurrent() &&
    !torn &&
    !(reviewBranchName && resolver && resolver.resolverExpiresAt <= now)
  return {
    branchesExpiresAt: refs?.branchesExpiresAt ?? freshUntil,
    resolverExpiresAt: resolver?.resolverExpiresAt ?? (reviewSourceResolver ? freshUntil : 0),
    // Do not cache failed or incoherent snapshots; later lookups must be able to retry.
    cacheable: coherent && !probeFailed,
    coherent,
    probeFailed,
    ...(!torn && endingGitConfigSignature ? { gitConfigSignature: endingGitConfigSignature } : {}),
    upstreamsByBranchName: EMPTY_UPSTREAMS_MAP,
    rawUpstreamsByBranchName,
    ...(reviewSourceResolver ? { reviewSourceResolver } : {})
  }
}

export async function probeRawTrackedUpstreamBranches(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: TrackedUpstreamLocalGitOptions &
    Pick<GitExecOptions, 'observeGitRuntime' | 'canStart'> = {}
): Promise<{
  probeFailed: boolean
  rawUpstreamsByBranchName: Map<string, string>
}> {
  const args = [
    'for-each-ref',
    '--format=%(refname)%00%(upstream)%00%(upstream:remotename)',
    'refs/heads'
  ]
  requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
  try {
    const result = await withRepositoryGitCause(
      repoPath,
      localGitOptions,
      { family: 'refs', reason: 'tracked-upstream', cache: 'miss' },
      () => gitExecFileAsync(args, { cwd: repoPath, ...localGitOptions })
    )
    return {
      probeFailed: false,
      rawUpstreamsByBranchName: parseRawTrackedUpstreamBranches(result.stdout)
    }
  } catch {
    return { probeFailed: true, rawUpstreamsByBranchName: new Map() }
  }
}
