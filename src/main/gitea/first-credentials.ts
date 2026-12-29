import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { invalidateHostedReviewBranchCache } from '../source-control/hosted-review-branch-cache'
import { hostedReviewRepoScope } from '../source-control/hosted-review-scope-generations'
import { getGiteaAuthConfig, getGiteaAuthSnapshot, type GiteaAuthConfig } from './auth-config'
import { forgetGiteaHeadFilterSupport } from './pull-request-head-filter'
import { invalidateGiteaPullRequestScans } from './pull-request-scan-cache'

type ReviewRepo = { repoPath: string; executionHostId: ExecutionHostId }

type FirstCredentials = {
  /** Ends with the first capture (5 s per shell; only Windows has a second one, and it never waits). True if it brought another token or URL. */
  changed: Promise<boolean>
  /** Repos whose reviews were read before the capture ended. */
  earlyReads: Map<string, ReviewRepo>
}

let first: FirstCredentials | null = null

/** Never waits; null once the login shell has answered or when it cannot matter. All callers share one result. */
export async function pendingFirstGiteaCredentials(): Promise<FirstCredentials | null> {
  const { config, firstRun } = await getGiteaAuthSnapshot()
  if (!firstRun) {
    return null
  }
  if (!first) {
    const earlyReads = new Map<string, ReviewRepo>()
    first = { earlyReads, changed: firstRun.then(() => settle(config, earlyReads)) }
  }
  return first
}

async function settle(
  before: GiteaAuthConfig,
  earlyReads: ReadonlyMap<string, ReviewRepo>
): Promise<boolean> {
  first = null
  const { token, apiBaseUrl } = await getGiteaAuthConfig()
  if (token === before.token && apiBaseUrl === before.apiBaseUrl) {
    return false
  }
  invalidateGiteaPullRequestScans()
  forgetGiteaHeadFilterSupport()
  for (const { repoPath, executionHostId } of earlyReads.values()) {
    invalidateHostedReviewBranchCache(repoPath, executionHostId)
  }
  return true
}

/** Never waits: a review read before the login shell answered is forgotten if the shell brings other credentials. */
export async function noteGiteaReviewRead({
  repoPath,
  executionHostId
}: ReviewRepo): Promise<void> {
  const pending = await pendingFirstGiteaCredentials()
  pending?.earlyReads.set(hostedReviewRepoScope(repoPath, executionHostId), {
    repoPath,
    executionHostId
  })
}
