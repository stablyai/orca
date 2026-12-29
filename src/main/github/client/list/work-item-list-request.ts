import type { ClassifiedError } from '../../../../shared/errors/classified-error'
import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
import { GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE } from '../../../../shared/github/work-items/work-item-ssh-error'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import {
  getGitHubApiRepositoryForRemote,
  getOriginGitHubApiRepository
} from '../../repositories/github-api-repository-remote-probe'
import { WORK_ITEM_PR_LIST_JSON_FIELDS, type MainWorkItem } from './../map/work-item-field-coercion'
import {
  buildWorkItemSearch,
  quoteGitHubSearchValue,
  workItemSortQualifier,
  wrapTopLevelOrSearchText,
  type WorkItemListSort
} from './work-item-search-query'
export type WorkItemRestGate = <T>(task: () => Promise<T>) => Promise<T>

export type WorkItemListRequest = {
  args: string[]
  offset: number
  search: string
}

export function normalizeWorkItemPage(page: number | undefined): number {
  return typeof page === 'number' && Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1
}

export function buildWorkItemListRequest(args: {
  kind: 'issue' | 'pr'
  ownerRepo: OwnerRepo
  limit: number
  query: ParsedTaskQuery
  page: number
  sort?: WorkItemListSort
}): WorkItemListRequest {
  const { kind, ownerRepo, limit, query, page, sort } = args
  if (kind === 'issue') {
    const { search, advanced } = buildWorkItemSearch(ownerRepo, { ...query, scope: 'issue' })
    const restSort = sort === 'updated' ? 'updated' : 'created'
    return {
      args: [
        'api',
        '--cache',
        '120s',
        `search/issues?q=${encodeURIComponent(search)}&sort=${restSort}&order=desc&per_page=${limit}&page=${page}${advanced ? '&advanced_search=true' : ''}`,
        '--jq',
        '.items'
      ],
      offset: 0,
      search
    }
  }

  // gh pr list adds repo: and type:pr itself; an extra is:pr empties private-repo results for ghu_ tokens.
  const searchParts: string[] = []
  if (query.state === 'open') {
    searchParts.push('is:open')
  } else if (query.state === 'closed') {
    searchParts.push('is:closed', '-is:merged')
  } else if (query.state === 'merged') {
    searchParts.push('is:merged')
  }

  if (query.draft) {
    searchParts.push('draft:true')
  }

  if (query.assignee) {
    searchParts.push(`assignee:${quoteGitHubSearchValue(query.assignee)}`)
  }
  const authorTerms = query.authors.map((author) => `author:${quoteGitHubSearchValue(author)}`)
  // search/issues ORs repeated author:, but gh pr list's advanced search ANDs them.
  if (authorTerms.length > 1) {
    searchParts.push(`(${authorTerms.join(' OR ')})`)
  } else {
    searchParts.push(...authorTerms)
  }
  for (const label of query.labels) {
    searchParts.push(`label:${quoteGitHubSearchValue(label)}`)
  }
  if (query.reviewRequested) {
    searchParts.push(`review-requested:${quoteGitHubSearchValue(query.reviewRequested)}`)
  }
  if (query.reviewedBy) {
    searchParts.push(`reviewed-by:${quoteGitHubSearchValue(query.reviewedBy)}`)
  }
  const freeText = query.freeText.trim()
  if (freeText) {
    // Keep a top-level OR inside preceding PR filters and before sort:created-desc.
    searchParts.push(wrapTopLevelOrSearchText(freeText))
  }

  // Rich PR fields require gh pr list; align its sort order with numbered issue searches.
  searchParts.push(workItemSortQualifier(sort))
  const out = [
    'pr',
    'list',
    '--limit',
    String(Math.min(page * limit, 1000)),
    '--state',
    'all',
    '--json',
    WORK_ITEM_PR_LIST_JSON_FIELDS
  ]
  out.push('--repo', `${ownerRepo.owner}/${ownerRepo.repo}`)
  out.push('--search', searchParts.join(' '))
  return {
    args: out,
    offset: (page - 1) * limit,
    search: `( ${searchParts.join(' ')} ) repo:${ownerRepo.owner}/${ownerRepo.repo} type:pr`
  }
}

// Carry per-source failures through IPC so pagination cannot mistake them for end-of-data.
export type PartialWorkItemsResult = {
  items: MainWorkItem[]
  issuesError?: ClassifiedError
  prsError?: ClassifiedError
}

export function assertSshRepoHasResolvedGitHubSource(args: {
  connectionId?: string | null
  issueOwnerRepo: OwnerRepo | null
  prOwnerRepo: OwnerRepo | null
}): void {
  if (!args.connectionId || args.issueOwnerRepo || args.prOwnerRepo) {
    return
  }
  // SSH-only paths cannot let gh infer a local repository.
  throw new Error(GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE)
}

export type ResolvedPrWorkItemSource = {
  source: OwnerRepo | null
  originCandidate: OwnerRepo | null
  upstreamCandidate: OwnerRepo | null
}

/** Only explicit origin is origin-only; other preferences retain upstream-first candidate resolution. */
export async function resolvePrWorkItemSource(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ResolvedPrWorkItemSource> {
  const originCandidatePromise = getOriginGitHubApiRepository(
    repoPath,
    connectionId,
    localGitOptions
  )
  const upstreamCandidatePromise = getGitHubApiRepositoryForRemote(
    repoPath,
    'upstream',
    connectionId,
    localGitOptions
  )
  const [originCandidate, upstreamCandidate] = await Promise.all([
    originCandidatePromise,
    upstreamCandidatePromise
  ])
  // Fork contribution PRs live upstream; explicit origin alone selects the fork namespace.
  const source = preference === 'origin' ? originCandidate : (upstreamCandidate ?? originCandidate)
  return { source, originCandidate, upstreamCandidate }
}
