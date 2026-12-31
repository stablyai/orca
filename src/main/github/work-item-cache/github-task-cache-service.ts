import type { GhAccountBinding } from '#shared/github/accounts/account-binding'
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { ParsedTaskQuery } from '#shared/work-items/task-query'
import {
  canServeIssueQueryFromCache,
  filterAndRankCachedIssues,
  isUnfilteredIssueListQuery,
  issueCacheStateForQuery
} from './github-task-cache-filter'
import {
  buildGitHubTaskCacheAccountScope,
  buildGitHubTaskCacheKey
} from './github-task-cache-scope'
import { getDefaultGitHubTaskCacheStore, toMainWorkItem } from './github-task-cache-store'

type MainWorkItem = Omit<GitHubWorkItem, 'repoId'>

export type GitHubTaskCacheExecutionContext = {
  ownerRepo: OwnerRepo
  connectionId?: string | null
  wslDistro?: string
  ghAccount?: GhAccountBinding
  host?: string
  env?: NodeJS.ProcessEnv
}

const activeRevalidations = new Map<string, Promise<void>>()

type ActiveFetchState = {
  generation: number
  inFlight: number
}

const activeIssueFetches = new Map<string, ActiveFetchState>()

type IssuePageFetchToken = {
  readonly key: string
  readonly generation: number
  readonly startedAt: number
  overlapped: boolean
}

export function beginIssuePageFetch(
  context: GitHubTaskCacheExecutionContext,
  query: ParsedTaskQuery
): IssuePageFetchToken {
  const key = buildGitHubTaskCacheKey({
    accountScope: accountScopeForExecution(context),
    ownerRepo: context.ownerRepo,
    state: issueCacheStateForQuery(query)
  })
  const current = activeIssueFetches.get(key)
  const generation = (current?.generation ?? 0) + 1
  const inFlight = (current?.inFlight ?? 0) + 1
  activeIssueFetches.set(key, { generation, inFlight })
  return {
    key,
    generation,
    startedAt: Date.now(),
    overlapped: inFlight > 1
  }
}

export function endIssuePageFetch(token: IssuePageFetchToken): {
  isLatest: boolean
  overlapped: boolean
} {
  const current = activeIssueFetches.get(token.key)
  if (!current) {
    return { isLatest: true, overlapped: token.overlapped }
  }
  const isLatest = current.generation === token.generation
  const overlapped = token.overlapped || current.inFlight > 1 || !isLatest
  const remaining = current.inFlight - 1
  if (remaining <= 0) {
    activeIssueFetches.delete(token.key)
  } else {
    current.inFlight = remaining
  }
  return { isLatest, overlapped }
}

export function accountScopeForExecution(context: GitHubTaskCacheExecutionContext): string {
  return buildGitHubTaskCacheAccountScope({
    host: context.ownerRepo.host ?? context.host,
    ghAccount: context.ghAccount,
    connectionId: context.connectionId,
    wslDistro: context.wslDistro,
    env: context.env
  })
}

export async function tryReadCachedIssuePage(args: {
  context: GitHubTaskCacheExecutionContext
  query: ParsedTaskQuery
  limit: number
  page: number
  noCache?: boolean
  onStaleRevalidate?: () => Promise<void>
}): Promise<MainWorkItem[] | null> {
  if (args.noCache) {
    return null
  }
  const store = getDefaultGitHubTaskCacheStore()
  if (!store || !canServeIssueQueryFromCache(args.query)) {
    return null
  }
  const accountScope = accountScopeForExecution(args.context)
  const state = issueCacheStateForQuery(args.query)
  const keyParts = { accountScope, ownerRepo: args.context.ownerRepo, state }
  const lookup = await store.read(keyParts, { allowStale: true })
  if (lookup.status === 'miss') {
    return null
  }

  const offset = (args.page - 1) * args.limit
  const unfiltered = isUnfilteredIssueListQuery(args.query)
  // Filtered or fuzzy queries require a complete snapshot so matches on later pages are not hidden.
  if (!lookup.entry.complete && (!unfiltered || lookup.entry.items.length < offset + args.limit)) {
    return null
  }

  const allItems = lookup.entry.items.map(toMainWorkItem)
  const matched = filterAndRankCachedIssues(allItems, args.query)
  const pageItems = matched.slice(offset, offset + args.limit)

  if (lookup.status === 'stale' && args.onStaleRevalidate) {
    const key = buildGitHubTaskCacheKey(keyParts)
    if (!activeRevalidations.has(key)) {
      const task = args
        .onStaleRevalidate()
        .catch(() => {})
        .finally(() => {
          if (activeRevalidations.get(key) === task) {
            activeRevalidations.delete(key)
          }
        })
      activeRevalidations.set(key, task)
    }
  }
  return pageItems
}

export function recordFetchedIssuePage(args: {
  context: GitHubTaskCacheExecutionContext
  query: ParsedTaskQuery
  page: number
  items: readonly MainWorkItem[]
  complete: boolean
  fetchToken?: IssuePageFetchToken
  isLatest?: boolean
  overlapped?: boolean
}): void {
  if (args.isLatest === false) {
    return
  }
  const store = getDefaultGitHubTaskCacheStore()
  if (!store || args.page !== 1 || !isUnfilteredIssueListQuery(args.query)) {
    return
  }
  // Only an uncontested read can prove the listing ended within page 1; tiny partial probes stay out of disk cache.
  const complete = args.complete && args.overlapped !== true
  if (!complete && (args.overlapped === true || args.items.length < 10)) {
    return
  }
  const accountScope = accountScopeForExecution(args.context)
  const state = issueCacheStateForQuery(args.query)
  void store
    .write({ accountScope, ownerRepo: args.context.ownerRepo, state }, args.items, {
      complete,
      fetchedAt: args.fetchToken?.startedAt
    })
    .catch((error: unknown) => {
      console.warn('[github-task-cache] Failed to persist fetched issues:', error)
    })
}

export function invalidateGitHubTaskCacheForRepo(context: GitHubTaskCacheExecutionContext): void {
  const store = getDefaultGitHubTaskCacheStore()
  if (!store) {
    return
  }
  const accountScope = accountScopeForExecution(context)
  void store.invalidateRepo(accountScope, context.ownerRepo).catch((error: unknown) => {
    console.warn('[github-task-cache] Failed to invalidate cached issues:', error)
  })
}
