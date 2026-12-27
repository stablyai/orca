import { requestJsonPageAtBase } from './api-request'
import { matchesBranch } from './pull-request-head-ownership'
import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { scanGiteaPullRequests, type GiteaPullRequestScanResult } from './pull-request-scan-cache'

// Forgejo loads reviewers per listed PR, and one reused branch name can carry many PRs.
const HEAD_FILTER_LIMIT = 5
const IGNORED_FILTER_RETRY_MS = 6 * 60 * 60_000
const FAILED_FILTER_RETRY_MS = 5 * 60_000

// Keyed by server when it ignores the filter, by repository when the request failed.
const filterUnusableUntil = new Map<string, number>()
const firstReads = new Map<string, Promise<unknown>>()

type HeadFilterTarget = {
  apiBase: string
  pullsPath: string
  scanKey: string
  branchName: string
}

async function requestPullRequestsByHead(
  { apiBase, pullsPath, scanKey, branchName }: HeadFilterTarget,
  state: 'open' | 'all'
): Promise<GiteaPullRequestScanResult | null> {
  const result = await scanGiteaPullRequests(
    `${scanKey}::head-${state}::${branchName}`,
    async () => {
      const page = await requestJsonPageAtBase<RawGiteaPullRequest>(apiBase, pullsPath, {
        searchParams: { state, sort: 'recentupdate', head: branchName, limit: HEAD_FILTER_LIMIT }
      })
      return Array.isArray(page?.list) ? page : null
    },
    HEAD_FILTER_LIMIT,
    1
  )
  if (result.status === 'failed') {
    filterUnusableUntil.set(scanKey, Date.now() + FAILED_FILTER_RETRY_MS)
    return null
  }
  if (result.pullRequests.some((raw) => !matchesBranch(raw, branchName))) {
    filterUnusableUntil.set(apiBase, Date.now() + IGNORED_FILTER_RETRY_MS)
    return null
  }
  return result
}

function isFilterUnusable({ apiBase, scanKey }: HeadFilterTarget): boolean {
  return [apiBase, scanKey].some((key) => Date.now() < (filterUnusableUntil.get(key) ?? 0))
}

async function readPullRequestsByHead(
  target: HeadFilterTarget,
  state: 'open' | 'all'
): Promise<GiteaPullRequestScanResult | null> {
  const { apiBase } = target
  // One lookup finds out whether a server filters; a burst of cards must not each pay for that.
  const firstRead = firstReads.get(apiBase)
  if (firstRead) {
    await firstRead
  }
  if (isFilterUnusable(target)) {
    return null
  }
  const read = requestPullRequestsByHead(target, state)
  if (!firstRead) {
    firstReads.set(
      apiBase,
      read.catch(() => null)
    )
  }
  return read
}

/**
 * Forgejo 16+ filters listings by `head`; Gitea and older Forgejo ignore it.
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
    // Forgejo filters on the head branch alone, so no fork or AGit PR is missing from an empty list.
    return recent.pullRequests.length === 0 ? null : findVisible(recent.pullRequests)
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
  filterUnusableUntil.clear()
  firstReads.clear()
}
