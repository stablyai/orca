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
import { accountScopeForExecution } from '../../work-item-cache/github-task-cache-service'
import {
  DEFAULT_MAX_ISSUES_PER_ENTRY,
  getDefaultGitHubTaskCacheStore
} from '../../work-item-cache/github-task-cache-store'
import type { MainWorkItem } from '../map/work-item-field-coercion'
import { listIssueWorkItemPage } from './work-item-issue-page'

const DEFAULT_PREFETCH_ISSUES_LIMIT = 200
const PAGE_SIZE = 100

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
  const accountScope = accountScopeForExecution(cacheContext)
  if (!args.forceRefresh && store) {
    const existing = await store.read({
      accountScope,
      ownerRepo: args.ownerRepo,
      state: args.state
    })
    if (existing.status === 'fresh' && existing.entry.complete) {
      return {
        issueCount: existing.entry.items.length,
        fetchedAt: existing.entry.fetchedAt
      }
    }
  }

  const query = prefetchQueryForState(args.state)
  const collected: MainWorkItem[] = []
  const seenNumbers = new Set<number>()

  await acquire()
  try {
    let page = 1
    while (collected.length < limit) {
      const remaining = limit - collected.length
      const pageLimit = Math.min(PAGE_SIZE, remaining)
      const pageItems = await listIssueWorkItemPage({
        repoPath: args.repoPath,
        ownerRepo: args.ownerRepo,
        query,
        limit: pageLimit,
        page,
        options: ghOptions,
        connectionId: args.connectionId,
        localGitOptions,
        noCache: true,
        skipCacheWrite: true
      })
      for (const item of pageItems) {
        if (!seenNumbers.has(item.number)) {
          seenNumbers.add(item.number)
          collected.push(item)
        }
      }
      if (pageItems.length < pageLimit) {
        break
      }
      page += 1
    }
  } finally {
    release()
  }

  const fetchedAt = Date.now()
  if (store) {
    const entry = await store.write(
      { accountScope, ownerRepo: args.ownerRepo, state: args.state },
      collected,
      { complete: true, fetchedAt, persistImmediately: true }
    )
    return { issueCount: entry.items.length, fetchedAt: entry.fetchedAt }
  }
  return { issueCount: collected.length, fetchedAt }
}
