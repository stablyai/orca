import { BoundedMap } from '#shared/collections/bounded-map'
import { isDefaultGitHubHost } from '#shared/github/repositories/repository-identity-key'
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import {
  requestWorkItemSearch,
  workItemSearchEnded,
  WORK_ITEM_SEARCH_CACHE_MS,
  type WorkItemSearchType
} from './work-item-search-batch'
import { codeHostReadExecutionScope as workItemSearchScope } from '../../../source-control/code-host-read-execution-scope'

export const MAX_WORK_ITEM_SEARCH_PAGE_SIZE = 100

type PageInfo = { endCursor: string | null; hasNextPage: boolean }
export type SearchConnection<T> = { issueCount: number; pageInfo: PageInfo; nodes: T[] }
const cursors = new BoundedMap<string, { at: number; cursor: string }>({
  maxEntries: 1024,
  maxBytes: 1024 * 1024,
  sizeOf: (value, key) => Buffer.byteLength(key) + Buffer.byteLength(value.cursor) + 8
})

export function usesGraphqlWorkItemSearch(
  ownerRepo: OwnerRepo,
  options: GitHubRepoExecOptions
): boolean {
  return isDefaultGitHubHost(
    ownerRepo.host ?? options.host ?? options.env?.GH_HOST ?? process.env.GH_HOST
  )
}

export async function searchWorkItemCount(
  search: string,
  options: GitHubRepoExecOptions,
  searchType: WorkItemSearchType = 'ISSUE'
): Promise<number> {
  const { value: result } = await requestWorkItemSearch<{ issueCount: number }>({
    search,
    searchType,
    first: 1,
    selection: 'issueCount',
    options
  })
  if (!Number.isSafeInteger(result.issueCount) || result.issueCount < 0) {
    throw new Error('GitHub search response missing count')
  }
  return result.issueCount
}

export async function searchWorkItemPage<T>(args: {
  search: string
  repository?: { owner: string; repo: string }
  searchType?: WorkItemSearchType
  nodeSelection: string
  limit: number
  page: number
  options: GitHubRepoExecOptions
  noCache?: boolean
  skipExhausted?: boolean
  cacheResults?: boolean
  initialCursor?: { position: number; cursor: string }
}): Promise<{
  nodes: T[]
  acceptEnd?: () => void
  exhausted: boolean
  nextCursor?: { position: number; cursor: string }
}> {
  const { options, noCache } = args
  const environment = { ...(options.env ?? process.env) }
  if (!Number.isSafeInteger(args.limit) || args.limit < 1) {
    throw new Error('Invalid GitHub search page limit')
  }
  const limit = Math.min(MAX_WORK_ITEM_SEARCH_PAGE_SIZE, args.limit)
  const offset = (args.page - 1) * limit
  if (offset + limit > 1000) {
    throw new Error('Only the first 1000 search results are available (HTTP 422)')
  }
  const search = `${args.search} sort:created-desc`
  const execution = workItemSearchScope(options, environment)
  if (
    !noCache &&
    args.skipExhausted &&
    offset > 0 &&
    workItemSearchEnded(execution, args.search, args.searchType, offset)
  ) {
    return { nodes: [], exhausted: true }
  }
  const scope = JSON.stringify([execution, args.searchType ?? 'ISSUE', search])
  let position = 0
  let after: string | undefined
  if (
    args.initialCursor &&
    args.initialCursor.position > 0 &&
    args.initialCursor.position <= offset &&
    args.initialCursor.cursor
  ) {
    position = args.initialCursor.position
    after = args.initialCursor.cursor
  } else if (!noCache) {
    for (let at = offset; at > 0; at--) {
      const cached = cursors.get(`${scope}:${at}`)
      if (cached && Date.now() - cached.at < WORK_ITEM_SEARCH_CACHE_MS) {
        position = at
        after = cached.cursor
        break
      }
    }
  }
  const remember = (position: number, info: PageInfo, at: number): void => {
    if (
      typeof info.hasNextPage !== 'boolean' ||
      (info.endCursor !== null && typeof info.endCursor !== 'string')
    ) {
      throw new Error('GitHub search response invalid pagination')
    }
    if (info.hasNextPage && !info.endCursor) {
      throw new Error('GitHub search response missing cursor')
    }
    if (!noCache && info.endCursor) {
      cursors.set(`${scope}:${position}`, { at, cursor: info.endCursor })
    }
  }
  while (offset - position + limit > 100) {
    const first = Math.min(100, offset - position)
    const { value: skipped, at } = await requestWorkItemSearch<SearchConnection<never>>({
      search,
      repository: args.repository,
      searchType: args.searchType,
      countSearch: args.search,
      first,
      after,
      selection: 'issueCount pageInfo { endCursor hasNextPage }',
      options,
      environment,
      noCache,
      cacheResults: args.cacheResults
    })
    if (!skipped.pageInfo || !Number.isSafeInteger(skipped.issueCount)) {
      throw new Error('GitHub search response missing pagination')
    }
    if (skipped.issueCount <= offset) {
      return { nodes: [], exhausted: true }
    }
    if (!skipped.pageInfo.hasNextPage) {
      throw new Error('GitHub search pagination ended before requested page')
    }
    position += first
    remember(position, skipped.pageInfo, at)
    after = skipped.pageInfo.endCursor ?? undefined
  }
  const {
    value: result,
    at,
    end
  } = await requestWorkItemSearch<SearchConnection<T>>({
    search,
    repository: args.repository,
    searchType: args.searchType,
    first: offset - position + limit,
    countSearch: args.search,
    after,
    selection: `issueCount pageInfo { endCursor hasNextPage } nodes { ${args.nodeSelection} }`,
    options,
    environment,
    noCache,
    cacheResults: args.cacheResults
  })
  if (!Array.isArray(result.nodes) || !result.pageInfo) {
    throw new Error('GitHub search response missing page')
  }
  const nextPosition = position + result.nodes.length
  remember(nextPosition, result.pageInfo, at)
  const nodes = result.nodes.slice(offset - position, offset - position + limit)
  const exhausted = !result.pageInfo.hasNextPage && nextPosition === result.issueCount
  const nextCursor = result.pageInfo.endCursor
    ? { position: nextPosition, cursor: result.pageInfo.endCursor }
    : undefined
  if (!end || !exhausted) {
    return { nodes, exhausted, ...(nextCursor ? { nextCursor } : {}) }
  }
  // Wait for the provider-specific fields to pass validation before skipping a later page.
  return {
    nodes,
    exhausted: true,
    ...(nextCursor ? { nextCursor } : {}),
    acceptEnd: () => {
      end.count = result.issueCount
    }
  }
}
