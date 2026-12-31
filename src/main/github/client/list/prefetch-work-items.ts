import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubTaskCacheState } from '#shared/github/work-items/github-task-cache-types'
import { parseTaskQuery } from '#shared/work-items/task-query'
import { acquire, release } from '../../execution/github-operation-slots'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import { resolveAccountScopeForExecution } from '../../work-item-cache/github-task-cache-service'
import {
  DEFAULT_MAX_ISSUES_PER_ENTRY,
  getDefaultGitHubTaskCacheStore
} from '../../work-item-cache/github-task-cache-store'
import type { MainWorkItem } from '../map/work-item-field-coercion'
import { listIssueWorkItemPageDetailed } from './work-item-issue-page'
import { MAX_WORK_ITEM_SEARCH_PAGE_SIZE } from './work-item-search-page'

const DEFAULT_PREFETCH_ISSUES_LIMIT = 200
const MAX_GITHUB_SEARCH_RESULTS = 1000

function prefetchQueryForState(state: GitHubTaskCacheState) {
  if (state === 'open') {
    return parseTaskQuery('is:issue is:open')
  }
  if (state === 'closed') {
    return parseTaskQuery('is:issue is:closed')
  }
  return parseTaskQuery('is:issue state:all')
}

export async function prefetchGitHubRepoIssues(args: {
  repoPath: string
  ownerRepo: OwnerRepo
  state: GitHubTaskCacheState
  limit?: number
  connectionId?: string | null
  localGitOptions?: LocalGitExecOptions
  forceRefresh?: boolean
}): Promise<{ issueCount: number; fetchedAt: number }> {
  const limit = Math.max(
    1,
    Math.min(DEFAULT_MAX_ISSUES_PER_ENTRY, Math.floor(args.limit ?? DEFAULT_PREFETCH_ISSUES_LIMIT))
  )
  const localGitOptions = args.localGitOptions ?? {}
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(args.repoPath, args.connectionId, localGitOptions)),
    ...githubHostExecOptions(args.ownerRepo)
  }
  const cacheContext = {
    ownerRepo: args.ownerRepo,
    connectionId: args.connectionId,
    wslDistro: ghOptions.wslDistro ?? localGitOptions.wslDistro,
    ghAccount: ghOptions.ghAccount ?? localGitOptions.ghAccount,
    host: ghOptions.host
  }
  const store = getDefaultGitHubTaskCacheStore()
  const accountScope = await resolveAccountScopeForExecution(cacheContext)
  if (store && !accountScope) {
    throw new Error(
      'Could not determine active GitHub account for cache isolation. Bind a GitHub account or log in with gh.'
    )
  }
  if (!args.forceRefresh && store && accountScope) {
    const existing = await store.read({
      accountScope,
      ownerRepo: args.ownerRepo,
      state: args.state
    })
    if (existing.status === 'fresh' && existing.entry.complete) {
      const issueCount =
        args.state === 'all'
          ? existing.entry.items.length
          : existing.entry.items.filter((item) => item.state === args.state).length
      return {
        issueCount,
        fetchedAt: existing.entry.fetchedAt
      }
    }
  }

  const query = prefetchQueryForState(args.state)
  const startedAt = store ? store.nowMs() : Date.now()
  const startSeq = store?.currentMutationSeq()
  const collected: MainWorkItem[] = []
  const seenNumbers = new Set<number>()
  // Keep pageLimit constant across pages so searchWorkItemPage offsets advance monotonically without re-fetching.
  const pageLimit = Math.min(MAX_WORK_ITEM_SEARCH_PAGE_SIZE, limit)
  let exhausted = false

  await acquire()
  try {
    let page = 1
    let nextCursor: { position: number; cursor: string } | undefined
    while (collected.length < limit && page * pageLimit <= MAX_GITHUB_SEARCH_RESULTS) {
      const pageResult = await listIssueWorkItemPageDetailed({
        repoPath: args.repoPath,
        ownerRepo: args.ownerRepo,
        query,
        limit: pageLimit,
        page,
        options: ghOptions,
        connectionId: args.connectionId,
        localGitOptions,
        noCache: true,
        skipCacheWrite: true,
        initialCursor: nextCursor
      })
      nextCursor = pageResult.nextCursor
      for (const item of pageResult.items) {
        if (!seenNumbers.has(item.number)) {
          seenNumbers.add(item.number)
          collected.push(item)
        }
      }
      if (pageResult.exhausted) {
        exhausted = true
        break
      }
      if (pageResult.items.length === 0) {
        break
      }
      page += 1
    }
  } finally {
    release()
  }

  const truncated = collected.length > limit
  const finalItems = truncated ? collected.slice(0, limit) : collected
  // Only mark complete when pagination actually reached the end and no items were trimmed by limit.
  const complete = exhausted && !truncated

  if (store && accountScope) {
    const entry = await store.write(
      { accountScope, ownerRepo: args.ownerRepo, state: args.state },
      finalItems,
      { complete, fetchedAt: startedAt, startSeq, persistImmediately: true }
    )
    return {
      issueCount: entry?.items.length ?? finalItems.length,
      fetchedAt: entry?.fetchedAt ?? startedAt
    }
  }
  return { issueCount: finalItems.length, fetchedAt: startedAt }
}
