import type {
  GiteaPrListPage,
  GiteaPrListState,
  GiteaPrSummary
} from '#shared/source-control/gitea/gitea-pr-types'
import { requestJsonPageAtBase } from './api-request'
import { mapGiteaPrSummary, type RawGiteaPullRequest } from './pull-request-summary'
import { clampGiteaPage, resolveGiteaPrRepo, type GiteaLocalGitOptions } from './pull-request-read'

// Forgejo may spend several seconds loading reviewers for one pulls page.
const LIST_TIMEOUT_MS = 15_000
export const GITEA_PR_PAGE_MAX = 50
// A filtered page can come back empty while later pages match; look ahead before reporting nothing.
const FILTER_LOOKAHEAD_PAGES = 3

export type GiteaListPullRequestsArgs = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: GiteaLocalGitOptions
  state?: GiteaPrListState
  page?: number
  perPage?: number
  query?: string | null
}

/** Gitea files drafts under open and merged under closed, so those two lists are filtered from a wider one. */
function serverStateFor(state: GiteaPrListState): 'open' | 'closed' | 'all' {
  return state === 'open' ? 'open' : state === 'all' ? 'all' : 'closed'
}

function matchesState(summary: GiteaPrSummary, state: GiteaPrListState): boolean {
  if (state === 'all') {
    return true
  }
  if (state === 'open') {
    return summary.state === 'open' || summary.state === 'draft'
  }
  return summary.state === state
}

function matchesQuery(summary: GiteaPrSummary, query: string): boolean {
  if (!query) {
    return true
  }
  const haystack = [
    summary.title,
    `#${summary.number}`,
    String(summary.number),
    summary.author ?? '',
    summary.headRef,
    summary.baseRef,
    summary.headLabel ?? ''
  ]
    .join('\n')
    .toLowerCase()
  return haystack.includes(query)
}

export async function listGiteaPullRequests(
  args: GiteaListPullRequestsArgs
): Promise<GiteaPrListPage | null> {
  const resolved = await resolveGiteaPrRepo(args.repoPath, args.connectionId, args.localGitOptions)
  if (!resolved) {
    return null
  }
  const state = args.state ?? 'open'
  const query = (args.query ?? '').trim().toLowerCase()
  const page = clampGiteaPage(args.page, 1, 100_000)
  const perPage = clampGiteaPage(args.perPage, 30, GITEA_PR_PAGE_MAX)
  const serverState = serverStateFor(state)
  const needsFilter = query !== '' || state === 'closed' || state === 'merged'
  const items: GiteaPrSummary[] = []
  let hasMore = false
  let totalCount: number | null = null
  let serverPage = page
  // The cursor is the page this call finished reading, so the next request continues after it.
  let consumedPage = page
  for (let lookahead = 0; ; lookahead++) {
    const result = await requestJsonPageAtBase<RawGiteaPullRequest>(
      resolved.apiBase,
      `/repos/${resolved.repoPath}/pulls`,
      {
        searchParams: {
          state: serverState,
          // The newest closes first, so Merged and Closed pages fill from the top.
          sort: serverState === 'closed' ? 'recentclose' : 'recentupdate',
          page: serverPage,
          limit: perPage
        },
        timeoutMs: LIST_TIMEOUT_MS
      },
      true
    )
    if (!result) {
      break
    }
    consumedPage = serverPage
    if (totalCount === null && result.totalCount !== undefined) {
      totalCount = result.totalCount
    }
    for (const raw of result.list) {
      const summary = mapGiteaPrSummary(raw, resolved.repo)
      if (summary && matchesState(summary, state) && matchesQuery(summary, query)) {
        items.push(summary)
      }
    }
    hasMore = result.hasMore ?? result.list.length >= perPage
    if (!hasMore || !needsFilter || items.length > 0 || lookahead + 1 >= FILTER_LOOKAHEAD_PAGES) {
      break
    }
    serverPage += 1
  }
  return {
    items,
    page: consumedPage,
    hasMore,
    // The server counts unfiltered pulls; a filtered list has no count it could honestly show.
    totalCount: needsFilter ? null : totalCount
  }
}
