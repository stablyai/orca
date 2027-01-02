import {
  createGitReviewBranchSourceResolver,
  type GitReviewBranchSourceResolver
} from '#shared/git/remotes/git-review-branch-source'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../../git/command-runner/git-exec-options'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import { isNonGitHostDirectory } from '../../repositories/local-git-config-signature'
import {
  TRACKED_UPSTREAM_SNAPSHOT_CACHE_TTL_MS,
  getTrackedUpstreamRoute,
  parseRawTrackedUpstreamBranches,
  readTrackedUpstreamConfigSignature,
  type TrackedUpstreamBranch,
  type TrackedUpstreamRoute,
  type TrackedUpstreamSnapshotProbeResult
} from './tracked-upstream-cache'

export type TrackedUpstreamLocalGitOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

const EMPTY_UPSTREAMS_MAP = new Map<string, TrackedUpstreamBranch | null>()

export const TRACKED_UPSTREAM_ROUTE_CHANGED: TrackedUpstreamSnapshotProbeResult = {
  expiresAt: 0,
  cacheable: false,
  coherent: false,
  probeFailed: true,
  upstreamsByBranchName: EMPTY_UPSTREAMS_MAP
}

export async function probeTrackedUpstreamSnapshot(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: TrackedUpstreamLocalGitOptions = {},
  reviewSourceOnly = false,
  route: TrackedUpstreamRoute = getTrackedUpstreamRoute(repoPath, connectionId, localGitOptions)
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
  const startingConfig = await readTrackedUpstreamConfigSignature(repoPath, route)
  if (!routeIsCurrent()) {
    return TRACKED_UPSTREAM_ROUTE_CHANGED
  }
  if (
    route.signed &&
    startingConfig === undefined &&
    (await isNonGitHostDirectory({ repoPath, connectionId: null }))
  ) {
    return {
      expiresAt: 0,
      cacheable: false,
      coherent: true,
      probeFailed: true,
      upstreamsByBranchName: EMPTY_UPSTREAMS_MAP
    }
  }
  const gitOptions = {
    ...localGitOptions,
    observeGitRuntime,
    ...(process.platform === 'win32' ? { canStart: () => !routeChanged } : {})
  }
  let probeFailed = false
  let rawUpstreamsByBranchName: Map<string, string> | undefined
  let reviewSourceResolver: GitReviewBranchSourceResolver | undefined
  if (reviewSourceOnly) {
    requireReachableGitRoute(getConnectionExecutionHostId(connectionId))
    try {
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
  } else {
    const probed = await probeRawTrackedUpstreamBranches(repoPath, connectionId, gitOptions)
    probeFailed = probed.probeFailed
    rawUpstreamsByBranchName = probed.rawUpstreamsByBranchName
  }
  const endingConfig = routeIsCurrent()
    ? await readTrackedUpstreamConfigSignature(repoPath, route)
    : undefined
  const torn = startingConfig?.signature !== endingConfig?.signature
  const coherent = routeIsCurrent() && !torn
  const signedConfig = torn ? undefined : endingConfig
  return {
    // Joined callers and the published entry share the deadline from probe completion.
    expiresAt: Date.now() + (signedConfig?.ttlMs ?? TRACKED_UPSTREAM_SNAPSHOT_CACHE_TTL_MS),
    // Do not cache failed or incoherent snapshots; later lookups must be able to retry.
    cacheable: coherent && !probeFailed,
    coherent,
    probeFailed,
    ...(signedConfig ? { gitConfigSignature: signedConfig.signature } : {}),
    upstreamsByBranchName: EMPTY_UPSTREAMS_MAP,
    ...(rawUpstreamsByBranchName ? { rawUpstreamsByBranchName } : {}),
    ...(reviewSourceResolver ? { reviewSourceResolver } : {})
  }
}

async function probeRawTrackedUpstreamBranches(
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
