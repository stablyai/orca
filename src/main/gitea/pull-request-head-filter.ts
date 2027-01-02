import { requestJsonAtBase, requestJsonPageAtBase } from './api-request'
import { matchesBranch } from './pull-request-head-ownership'
import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { scanGiteaPullRequests, type GiteaPullRequestScanResult } from './pull-request-scan-cache'
import type { GiteaResolvedAuth } from './requests/gitea-request'

// Forgejo loads reviewers per listed PR, and one reused branch name can carry many PRs.
const HEAD_FILTER_LIMIT = 5
const FIRST_FORGEJO_MAJOR_WITH_HEAD_FILTER = 16
const SERVER_VERSION_TTL_MS = 6 * 60 * 60_000
const FAILED_READ_RETRY_MS = 5 * 60_000

type HeadFilterSupport = { isSupported: Promise<boolean>; expiresAt: number }

// Keyed by server.
const supportByApiBase = new Map<string, HeadFilterSupport>()
// Keyed by repository, whose filtered listing failed or named another branch.
const filterUnusableUntil = new Map<string, number>()
const firstReads = new Map<string, Promise<unknown>>()

type HeadFilterTarget = {
  auth: GiteaResolvedAuth
  pullsPath: string
  scanKey: string
  branchName: string
}

/** Forgejo reports `16.0.1+gitea-1.22.0`; Gitea never has the suffix. */
function isForgejoWithHeadFilter(version: string): boolean {
  const major = /^(\d+)\..*\+gitea-/.exec(version)?.[1]
  return major !== undefined && Number(major) >= FIRST_FORGEJO_MAJOR_WITH_HEAD_FILTER
}

export function supportsHeadFilter({ apiBaseUrl, token }: GiteaResolvedAuth): Promise<boolean> {
  const known = supportByApiBase.get(apiBaseUrl)
  if (known && Date.now() < known.expiresAt) {
    return known.isSupported
  }
  const readVersion = async (): Promise<boolean> => {
    const reply = await requestJsonAtBase<{ version?: unknown }>(apiBaseUrl, '/version', {
      token
    }).catch(() => null)
    const version = reply?.version
    const isRead = typeof version === 'string'
    support.expiresAt = Date.now() + (isRead ? SERVER_VERSION_TTL_MS : FAILED_READ_RETRY_MS)
    return isRead && isForgejoWithHeadFilter(version)
  }
  // Writes only to its own entry, so a read from before new credentials cannot answer after them.
  const support: HeadFilterSupport = { isSupported: readVersion(), expiresAt: Infinity }
  supportByApiBase.set(apiBaseUrl, support)
  return support.isSupported
}

async function requestPullRequestsByHead(
  { auth, pullsPath, scanKey, branchName }: HeadFilterTarget,
  state: 'open' | 'all'
): Promise<GiteaPullRequestScanResult | null> {
  const result = await scanGiteaPullRequests(
    `${scanKey}::head-${state}::${branchName}`,
    async () => {
      const page = await requestJsonPageAtBase<RawGiteaPullRequest>(auth.apiBaseUrl, pullsPath, {
        searchParams: { state, sort: 'recentupdate', head: branchName, limit: HEAD_FILTER_LIMIT },
        token: auth.token
      })
      return Array.isArray(page?.list) ? page : null
    },
    HEAD_FILTER_LIMIT,
    1
  )
  if (
    result.status === 'failed' ||
    result.pullRequests.some((raw) => !matchesBranch(raw, branchName))
  ) {
    filterUnusableUntil.set(scanKey, Date.now() + FAILED_READ_RETRY_MS)
    return null
  }
  return result
}

async function readPullRequestsByHead(
  target: HeadFilterTarget,
  state: 'open' | 'all'
): Promise<GiteaPullRequestScanResult | null> {
  const { auth, scanKey } = target
  if (!(await supportsHeadFilter(auth))) {
    return null
  }
  // One lookup finds out whether the filter fails; a burst of cards must not each pay for that.
  const firstRead = firstReads.get(scanKey)
  if (firstRead) {
    await firstRead
  }
  if (Date.now() < (filterUnusableUntil.get(scanKey) ?? 0)) {
    return null
  }
  const read = requestPullRequestsByHead(target, state)
  if (firstRead) {
    return read
  }
  const settled = read.catch(() => null)
  firstReads.set(scanKey, settled)
  try {
    return await read
  } finally {
    if (firstReads.get(scanKey) === settled) {
      firstReads.delete(scanKey)
    }
  }
}

/**
 * Asks Forgejo 16+ alone: older Forgejo ignores `head`, and Gitea's own filter leaves out fork PRs.
 * Undefined means only the repository scan can answer, null that the branch has no current PR.
 */
export async function findPullRequestByHeadFilter(
  target: HeadFilterTarget,
  linkedPRNumber: number | null | undefined,
  findVisible: (
    pulls: readonly RawGiteaPullRequest[]
  ) => Promise<RawGiteaPullRequest | null | undefined>
): Promise<RawGiteaPullRequest | null | undefined> {
  const recent = await readPullRequestsByHead(target, 'all')
  if (!recent) {
    return undefined
  }
  if (recent.status === 'complete') {
    // Forgejo filters on the head branch alone, so no fork or AGit PR is missing from a complete list.
    return (await findVisible(recent.pullRequests)) ?? null
  }
  const open = await readPullRequestsByHead(target, 'open')
  if (open?.status !== 'complete' || open.pullRequests.length === 0) {
    return undefined
  }
  const found = await findVisible([...recent.pullRequests, ...open.pullRequests])
  // Older merged, closed or linked PRs of a reused name can be missing here; every open one is listed.
  const isDecided =
    found &&
    ['open', 'draft'].includes(mapGiteaPullRequestState(found)) &&
    (linkedPRNumber == null || found.number === linkedPRNumber)
  return isDecided ? found : undefined
}

export function forgetGiteaHeadFilterSupport(): void {
  supportByApiBase.clear()
  filterUnusableUntil.clear()
  firstReads.clear()
}
