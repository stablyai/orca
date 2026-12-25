// Perf contract for STA-32827 (#77647, #77894): listWorkItemQueries must batch a project's
// GitHub GraphQL searches ("For you": review, mine, assigned) into one aliased GraphQL request
// per project (3 -> 1 for 1 repo; 60 -> 20 for 20 repos) while preserving partial-error isolation
// and serializing non-GraphQL / REST fallback search calls per operation slot.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { countIo } from '../../../../shared/testing/operation-count.test-support'
import type * as GitHubApiRepository from '../../repositories/github-api-repository'
import type * as WorkItemListRequest from './work-item-list-request'
import {
  repositoryMergeMetadataCache,
  repositoryMergeMetadataWriters
} from '../detect/repository-merge-metadata-cache'
import { WORK_ITEM_SEARCH_CACHE_MS } from './work-item-search-batch'
import { listWorkItemQueries } from './list-work-items'

type GhCall = {
  args: string[]
  cwd?: string
  host?: string
  stdin?: string
}

type ParsedSearchAlias = {
  alias: string
  searchType: string
  query: string
  first: number
}

const FOR_YOU_QUERIES = [
  'review-requested:@me is:pr is:open',
  'author:@me is:pr is:open',
  'assignee:@me is:issue is:open'
] as const

const {
  ghExecFileAsyncMock,
  resolveIssueSourceMock,
  resolvePrSourceMock,
  isTaskRepositoryIneligibleMock
} = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  resolveIssueSourceMock: vi.fn(),
  resolvePrSourceMock: vi.fn(),
  isTaskRepositoryIneligibleMock: vi.fn()
}))

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

vi.mock('../../repositories/github-api-repository', async (importOriginal) => {
  const original = await importOriginal<typeof GitHubApiRepository>()
  return {
    ...original,
    resolveIssueGitHubApiRepositorySource: resolveIssueSourceMock
  }
})

vi.mock('./work-item-list-request', async (importOriginal) => {
  const original = await importOriginal<typeof WorkItemListRequest>()
  return {
    ...original,
    resolvePrWorkItemSource: resolvePrSourceMock
  }
})

vi.mock('../../../git/remotes/task-repository-eligibility', () => ({
  isTaskRepositoryIneligible: isTaskRepositoryIneligibleMock
}))

function ownerRepoForPath(repoPath: string, host = 'github.com') {
  const repo = repoPath.split('/').pop() ?? 'repo'
  return { owner: 'acme', repo, host }
}

function makePrNode(repo: string, number: number, title: string, author: string) {
  return {
    __typename: 'PullRequest',
    number,
    title,
    state: 'OPEN',
    url: `https://github.com/acme/${repo}/pull/${number}`,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
    isDraft: false,
    headRefName: `branch-${number}`,
    baseRefName: 'main',
    headRefOid: `sha-${number}`,
    headRepositoryOwner: { login: 'acme' },
    author: {
      __typename: 'User',
      login: author,
      avatarUrl: 'https://avatars.example/u',
      name: author
    },
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
    reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } }
  }
}

function makeIssueNode(repo: string, number: number, title: string, author: string) {
  return {
    __typename: 'Issue',
    number,
    title,
    state: 'OPEN',
    stateReason: null,
    url: `https://github.com/acme/${repo}/issues/${number}`,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
    author: { __typename: 'User', login: author, avatarUrl: 'https://avatars.example/u' },
    issueDependenciesSummary: { blockedBy: 0 },
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
    assignees: { nodes: [], pageInfo: { hasNextPage: false } }
  }
}

function parseGraphqlSearchAliases(stdin: string): ParsedSearchAlias[] {
  const pattern =
    /(r\d+):\s*search\(type:\s*(\w+),\s*query:\s*"((?:[^"\\]|\\.)*)",\s*first:\s*(\d+)/g
  const matches: ParsedSearchAlias[] = []
  for (const match of stdin.matchAll(pattern)) {
    const parsedQuery: unknown = JSON.parse(`"${match[3]!}"`)
    if (typeof parsedQuery !== 'string') {
      throw new Error('Expected string query in GraphQL search selection')
    }
    matches.push({
      alias: match[1]!,
      searchType: match[2]!,
      query: parsedQuery,
      first: Number(match[4]!)
    })
  }
  return matches
}

function mergeMetadataPayload(): string {
  return JSON.stringify({
    data: {
      repository: {
        viewerDefaultMergeMethod: 'SQUASH',
        viewerPermission: 'WRITE',
        mergeCommitAllowed: true,
        rebaseMergeAllowed: true,
        squashMergeAllowed: true,
        autoMergeAllowed: true
      }
    }
  })
}

function setupRepoResolvers(host = 'github.com'): void {
  resolveIssueSourceMock.mockImplementation(async (repoPath: string) => ({
    source: ownerRepoForPath(repoPath, host),
    fellBack: false
  }))
  resolvePrSourceMock.mockImplementation(async (repoPath: string) => {
    const source = ownerRepoForPath(repoPath, host)
    return { source, originCandidate: source, upstreamCandidate: null }
  })
  isTaskRepositoryIneligibleMock.mockResolvedValue(false)
}

function isGraphqlSearchCall(call: GhCall): boolean {
  return (
    call.args[0] === 'api' &&
    call.args[1] === 'graphql' &&
    typeof call.stdin === 'string' &&
    call.stdin.includes(': search(')
  )
}

async function runWithFlushedTimers<T>(promise: Promise<T>, pending?: (() => void)[]): Promise<T> {
  let settled = false
  const tracked = promise.finally(() => {
    settled = true
  })
  for (let step = 0; step < 200 && !settled; step += 1) {
    if (pending && pending.length > 0) {
      for (const release of pending.splice(0)) {
        release()
      }
    }
    await vi.advanceTimersByTimeAsync(1)
  }
  return tracked
}

describe('listWorkItemQueries single GraphQL batch performance contract (STA-32827)', () => {
  let activeIo: ReturnType<typeof countIo> | null = null

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    repositoryMergeMetadataCache.clear()
    repositoryMergeMetadataWriters.clear()
    ghExecFileAsyncMock.mockReset()
    resolveIssueSourceMock.mockReset()
    resolvePrSourceMock.mockReset()
    isTaskRepositoryIneligibleMock.mockReset()
    setupRepoResolvers('github.com')
  })

  afterEach(async () => {
    activeIo?.restore()
    activeIo = null
    // Expire any pending search-cache eviction timer so module cache starts clean per test.
    await vi.advanceTimersByTimeAsync(WORK_ITEM_SEARCH_CACHE_MS)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('runs one aliased GraphQL search per project for 1 repo and 20 repos (3 -> 1, 60 -> 20)', async () => {
    activeIo = countIo()
    const calls: GhCall[] = []

    const execImpl = activeIo.wrap(
      'rpc',
      async (args: string[], options: { cwd?: string; host?: string; stdin?: string } = {}) => {
        const call: GhCall = { args, cwd: options.cwd, host: options.host, stdin: options.stdin }
        calls.push(call)
        if (isGraphqlSearchCall(call)) {
          const repo = (options.cwd ?? '/repos/repo-0').split('/').pop() ?? 'repo-0'
          const aliases = parseGraphqlSearchAliases(call.stdin!)
          const data: Record<string, unknown> = { rateLimit: { cost: 1 } }
          for (const entry of aliases) {
            if (entry.query.includes('review-requested:@me')) {
              data[entry.alias] = {
                issueCount: 1,
                pageInfo: { endCursor: `${repo}-review-c1`, hasNextPage: false },
                nodes: [makePrNode(repo, 101, `Review PR ${repo}`, 'bob')]
              }
            } else if (entry.query.includes('author:@me')) {
              data[entry.alias] = {
                issueCount: 1,
                pageInfo: { endCursor: `${repo}-mine-c1`, hasNextPage: false },
                nodes: [makePrNode(repo, 102, `My PR ${repo}`, 'alice')]
              }
            } else {
              data[entry.alias] = {
                issueCount: 1,
                pageInfo: { endCursor: `${repo}-assigned-c1`, hasNextPage: false },
                nodes: [makeIssueNode(repo, 103, `Assigned issue ${repo}`, 'carol')]
              }
            }
          }
          return { stdout: JSON.stringify({ data }), stderr: '' }
        }
        if (args[0] === 'api' && args[1] === 'graphql') {
          return { stdout: mergeMetadataPayload(), stderr: '' }
        }
        throw new Error(`Unexpected gh invocation: ${args.join(' ')}`)
      }
    )
    ghExecFileAsyncMock.mockImplementation(execImpl)

    // 1 repo × 3 queries (cold open): 1 GraphQL search + 1 coalesced merge metadata = 2 gh calls.
    const beforeOneCold = activeIo.read()
    const single = await runWithFlushedTimers(
      listWorkItemQueries('/repos/single-repo', FOR_YOU_QUERIES, 24, 1)
    )
    const oneColdSearchCalls = calls.filter(isGraphqlSearchCall)
    expect(oneColdSearchCalls).toHaveLength(1)
    expect(parseGraphqlSearchAliases(oneColdSearchCalls[0]!.stdin!).map((a) => a.alias)).toEqual([
      'r0',
      'r1',
      'r2'
    ])
    expect(activeIo.delta(beforeOneCold)).toEqual({ fs: 0, rpc: 2, sql: 0 })
    expect(single.results.map((entry) => entry.items.map((item) => item.number))).toEqual([
      [101],
      [102],
      [103]
    ])

    // 1 repo × 3 queries (noCache refresh, merge metadata warm): 1 GraphQL search = 1 gh call.
    calls.length = 0
    const beforeOneRefresh = activeIo.read()
    await runWithFlushedTimers(
      listWorkItemQueries('/repos/single-repo', FOR_YOU_QUERIES, 24, 1, undefined, null, true)
    )
    expect(calls.filter(isGraphqlSearchCall)).toHaveLength(1)
    expect(activeIo.delta(beforeOneRefresh)).toEqual({ fs: 0, rpc: 1, sql: 0 })

    // 20 repos × 3 queries (cold open): 20 GraphQL searches + 20 merge metadata = 40 gh calls.
    calls.length = 0
    const repoPaths = Array.from({ length: 20 }, (_, i) => `/repos/project-${i + 1}`)
    const beforeTwentyCold = activeIo.read()
    const twentyResults = await runWithFlushedTimers(
      Promise.all(repoPaths.map((path) => listWorkItemQueries(path, FOR_YOU_QUERIES, 24, 1)))
    )
    expect(calls.filter(isGraphqlSearchCall)).toHaveLength(20)
    expect(activeIo.delta(beforeTwentyCold)).toEqual({ fs: 0, rpc: 40, sql: 0 })
    expect(twentyResults).toHaveLength(20)
    for (const batch of twentyResults) {
      expect(batch.results.map((entry) => entry.items.map((item) => item.number))).toEqual([
        [101],
        [102],
        [103]
      ])
    }

    // 20 repos × 3 queries (noCache refresh, merge metadata warm): 20 GraphQL searches = 20 gh calls.
    calls.length = 0
    const beforeTwentyRefresh = activeIo.read()
    await runWithFlushedTimers(
      Promise.all(
        repoPaths.map((path) =>
          listWorkItemQueries(path, FOR_YOU_QUERIES, 24, 1, undefined, null, true)
        )
      )
    )
    expect(calls.filter(isGraphqlSearchCall)).toHaveLength(20)
    expect(activeIo.delta(beforeTwentyRefresh)).toEqual({ fs: 0, rpc: 20, sql: 0 })
  })

  it('isolates a partial GraphQL alias error to that entry while preserving sibling entries', async () => {
    const calls: GhCall[] = []
    ghExecFileAsyncMock.mockImplementation(
      async (args: string[], options: { cwd?: string; host?: string; stdin?: string } = {}) => {
        const call: GhCall = { args, cwd: options.cwd, host: options.host, stdin: options.stdin }
        calls.push(call)
        if (isGraphqlSearchCall(call)) {
          const aliases = parseGraphqlSearchAliases(call.stdin!)
          const data: Record<string, unknown> = { rateLimit: { cost: 1 } }
          const errors: { message: string; path: string[] }[] = []
          for (const entry of aliases) {
            if (entry.query.includes('author:@me')) {
              data[entry.alias] = null
              errors.push({ message: 'Query syntax rejected for mine', path: [entry.alias] })
            } else if (entry.query.includes('review-requested:@me')) {
              data[entry.alias] = {
                issueCount: 1,
                pageInfo: { endCursor: 'rev-c1', hasNextPage: false },
                nodes: [makePrNode('partial-repo', 201, 'Review PR', 'bob')]
              }
            } else {
              data[entry.alias] = {
                issueCount: 1,
                pageInfo: { endCursor: 'ass-c1', hasNextPage: false },
                nodes: [makeIssueNode('partial-repo', 203, 'Assigned issue', 'carol')]
              }
            }
          }
          const err = Object.assign(new Error('gh: GraphQL partial failure'), {
            stdout: JSON.stringify({ data, errors }),
            stderr: 'GraphQL: Query syntax rejected for mine'
          })
          throw err
        }
        if (args[0] === 'pr' && args[1] === 'list') {
          throw new Error('HTTP 422: Validation Failed for mine search')
        }
        if (args[0] === 'api' && args[1] === 'graphql') {
          return { stdout: mergeMetadataPayload(), stderr: '' }
        }
        throw new Error(`Unexpected gh invocation: ${args.join(' ')}`)
      }
    )

    const result = await runWithFlushedTimers(
      listWorkItemQueries('/repos/partial-repo', FOR_YOU_QUERIES, 24, 1)
    )

    expect(calls.filter(isGraphqlSearchCall)).toHaveLength(1)
    expect(calls.filter((call) => call.args[0] === 'pr' && call.args[1] === 'list')).toHaveLength(1)
    expect(result.results[0]?.items.map((item) => item.number)).toEqual([201])
    expect(result.results[0]?.errors).toBeUndefined()
    expect(result.results[1]?.items).toEqual([])
    expect(result.results[1]?.errors?.prs?.type).toBe('validation_error')
    expect(result.results[2]?.items.map((item) => item.number)).toEqual([203])
    expect(result.results[2]?.errors).toBeUndefined()
  })

  it('serializes GHES and GraphQL-fallback REST search calls per slot', async () => {
    // 1. GHES custom host bypasses GraphQL; REST search calls inside one batch stay serialized.
    setupRepoResolvers('github.corp.example')
    let restInFlight = 0
    let peakRestInFlight = 0
    const pendingRest: (() => void)[] = []
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      restInFlight += 1
      peakRestInFlight = Math.max(peakRestInFlight, restInFlight)
      await new Promise<void>((resolve) => {
        pendingRest.push(resolve)
      })
      restInFlight -= 1
      if (args[0] === 'pr' && args[1] === 'list') {
        return { stdout: '[]', stderr: '' }
      }
      if (args[0] === 'api' && args.some((arg) => arg.startsWith('search/issues?'))) {
        return { stdout: '[]', stderr: '' }
      }
      throw new Error(`Unexpected GHES gh invocation: ${args.join(' ')}`)
    })

    const ghesResult = await runWithFlushedTimers(
      listWorkItemQueries('/repos/ghes-repo', FOR_YOU_QUERIES, 24, 1),
      pendingRest
    )
    expect(peakRestInFlight).toBe(1)
    expect(ghesResult.results).toHaveLength(3)

    // 2. github.com where the single batched GraphQL call fails: 1 GraphQL attempt + serialized REST fallback.
    setupRepoResolvers('github.com')
    let graphqlAttempts = 0
    restInFlight = 0
    peakRestInFlight = 0
    ghExecFileAsyncMock.mockImplementation(
      async (args: string[], options: { stdin?: string } = {}) => {
        if (args[0] === 'api' && args[1] === 'graphql' && options.stdin?.includes(': search(')) {
          graphqlAttempts += 1
          throw new Error('HTTP 403: Resource not accessible by integration')
        }
        restInFlight += 1
        peakRestInFlight = Math.max(peakRestInFlight, restInFlight)
        await new Promise<void>((resolve) => {
          pendingRest.push(resolve)
        })
        restInFlight -= 1
        return { stdout: '[]', stderr: '' }
      }
    )

    const fallbackResult = await runWithFlushedTimers(
      listWorkItemQueries('/repos/fallback-repo', FOR_YOU_QUERIES, 24, 1),
      pendingRest
    )
    expect(graphqlAttempts).toBe(1)
    expect(peakRestInFlight).toBe(1)
    expect(fallbackResult.results).toHaveLength(3)
  })
})
