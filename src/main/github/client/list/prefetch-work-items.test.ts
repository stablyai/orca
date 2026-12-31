import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseTaskQuery } from '#shared/work-items/task-query'
import type * as GitHubApiRepository from '../../repositories/github-api-repository'
import type * as WorkItemListRequest from './work-item-list-request'
import { listWorkItems } from './list-work-items'
import { listIssueWorkItemPage } from './work-item-issue-page'
import { prefetchGitHubRepoIssues } from './prefetch-work-items'
import { createIssue } from '../../issues/issue-create'
import { invalidateGitHubTaskCacheForRepo } from '../../work-item-cache/github-task-cache-service'
import {
  _setGitHubTaskCacheStoreForTests,
  getDefaultGitHubTaskCacheStore,
  GitHubTaskCacheStore
} from '../../work-item-cache/github-task-cache-store'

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

function makeIssueNode(repo: string, number: number, title: string, state: 'OPEN' | 'CLOSED') {
  return {
    __typename: 'Issue',
    number,
    title,
    state,
    stateReason: null,
    url: `https://github.com/acme/${repo}/issues/${number}`,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-21T00:00:00Z',
    author: { __typename: 'User', login: 'remyleone', avatarUrl: 'https://avatars.example/r' },
    issueDependenciesSummary: { blockedBy: 0 },
    labels: { nodes: [{ name: 'enhancement', color: '0e8a16' }], pageInfo: { hasNextPage: false } },
    assignees: { nodes: [], pageInfo: { hasNextPage: false } }
  }
}

describe('prefetchGitHubRepoIssues and cached issue paging correctness', () => {
  let tempDir = ''
  let ghConfigDir = ''
  let store: GitHubTaskCacheStore

  async function writeGhHostsUser(user: string): Promise<void> {
    await mkdir(ghConfigDir, { recursive: true })
    await writeFile(
      join(ghConfigDir, 'hosts.yml'),
      `github.com:\n  git_protocol: https\n  user: ${user}\n`,
      'utf8'
    )
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'orca-prefetch-work-items-'))
    ghConfigDir = join(tempDir, 'gh-config')
    await writeGhHostsUser('remyleone')
    vi.stubEnv('GH_CONFIG_DIR', ghConfigDir)
    vi.stubEnv('GH_TOKEN', '')
    vi.stubEnv('GITHUB_TOKEN', '')
    store = new GitHubTaskCacheStore({
      filePath: join(tempDir, 'github-tasks-cache-v1.json'),
      ttlMs: 600_000
    })
    _setGitHubTaskCacheStoreForTests(store)
    ghExecFileAsyncMock.mockReset()
    resolveIssueSourceMock.mockReset()
    resolvePrSourceMock.mockReset()
    isTaskRepositoryIneligibleMock.mockReset()
    isTaskRepositoryIneligibleMock.mockResolvedValue(false)
  })

  afterEach(async () => {
    await getDefaultGitHubTaskCacheStore()?.flush()
    await store.flush()
    _setGitHubTaskCacheStoreForTests(null)
    vi.unstubAllEnvs()
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
    }
    vi.restoreAllMocks()
  })

  it('isolates unbound repo disk and SWR cache across active gh account switches (r5109006614)', async () => {
    const filePath = join(tempDir, 'account-switch-cache.json')
    let clock = Date.now()
    const timedStore = new GitHubTaskCacheStore({
      filePath,
      ttlMs: 10_000,
      staleWhileRevalidateMs: 60_000,
      now: () => clock
    })
    _setGitHubTaskCacheStoreForTests(timedStore)
    const ownerRepo = { owner: 'secret-org', repo: 'private-app', host: 'github.com' }
    resolveIssueSourceMock.mockResolvedValue({ source: ownerRepo, fellBack: false })
    resolvePrSourceMock.mockResolvedValue({
      source: ownerRepo,
      originCandidate: ownerRepo,
      upstreamCandidate: null
    })

    // Warm under active gh account "alice".
    await writeGhHostsUser('alice')
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'c1', hasNextPage: false },
            nodes: [makeIssueNode('private-app', 901, 'Alice confidential issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    await prefetchGitHubRepoIssues({
      repoPath: '/repos/private-app',
      ownerRepo,
      state: 'open',
      forceRefresh: true
    })

    // Switch active gh account to "bob" and reload store from disk (also verify SWR window).
    await writeGhHostsUser('bob')
    clock += 15_000
    const reloaded = new GitHubTaskCacheStore({
      filePath,
      ttlMs: 10_000,
      staleWhileRevalidateMs: 60_000,
      now: () => clock
    })
    _setGitHubTaskCacheStoreForTests(reloaded)
    ghExecFileAsyncMock.mockReset().mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'b1', hasNextPage: false },
            nodes: [makeIssueNode('private-app', 902, 'Bob visible issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })

    const bobResult = await listWorkItems({
      repoPath: '/repos/private-app',
      query: 'is:issue is:open',
      limit: 24,
      page: 1
    })
    expect(bobResult.items.map((item) => item.number)).toEqual([902])
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  it('uses fixed page size during prefetch for limits 101 and 199 and marks truncated prefetches incomplete (r5109006569, r5109006578)', async () => {
    const ownerRepo = { owner: 'acme', repo: 'big', host: 'github.com' }
    resolveIssueSourceMock.mockResolvedValue({ source: ownerRepo, fellBack: false })
    resolvePrSourceMock.mockResolvedValue({
      source: ownerRepo,
      originCandidate: ownerRepo,
      upstreamCandidate: null
    })
    const all250 = Array.from({ length: 250 }, (_, idx) =>
      makeIssueNode('big', 250 - idx, `Big issue #${250 - idx}`, 'OPEN')
    )

    const mockPaginatedSearch = (dataset: ReturnType<typeof makeIssueNode>[]) => {
      const requestedFirsts: number[] = []
      ghExecFileAsyncMock
        .mockReset()
        .mockImplementation(async (_args, options?: { stdin?: string }) => {
          const stdin = options?.stdin ?? ''
          const firstMatch = /first:\s*(\d+)/.exec(stdin)
          const afterMatch = /after:\s*"(\d+)"/.exec(stdin)
          const first = Number(firstMatch?.[1] ?? 100)
          const start = Number(afterMatch?.[1] ?? 0)
          requestedFirsts.push(first)
          const slice = dataset.slice(start, start + first)
          const end = start + slice.length
          return {
            stdout: JSON.stringify({
              data: {
                rateLimit: { cost: 1 },
                r0: {
                  issueCount: dataset.length,
                  pageInfo: {
                    endCursor: end > 0 ? String(end) : null,
                    hasNextPage: end < dataset.length
                  },
                  nodes: slice
                }
              }
            }),
            stderr: ''
          }
        })
      return requestedFirsts
    }

    // limit: 101 -> exactly 2 GraphQL requests (first=100, first=100), trimmed to 101 items.
    const firsts101 = mockPaginatedSearch(all250)
    const res101 = await prefetchGitHubRepoIssues({
      repoPath: '/repos/big',
      ownerRepo,
      state: 'open',
      limit: 101,
      forceRefresh: true
    })
    expect(firsts101).toEqual([100, 100])
    expect(res101.issueCount).toBe(101)

    // limit: 199 -> exactly 2 GraphQL requests (first=100, first=100), trimmed to 199 items.
    const firsts199 = mockPaginatedSearch(all250)
    const res199 = await prefetchGitHubRepoIssues({
      repoPath: '/repos/big',
      ownerRepo,
      state: 'open',
      limit: 199,
      forceRefresh: true
    })
    expect(firsts199).toEqual([100, 100])
    expect(res199.issueCount).toBe(199)

    // limit: 200 on 250 issues -> truncated (complete=false), so searching for #10 hits live GitHub.
    mockPaginatedSearch(all250)
    await prefetchGitHubRepoIssues({
      repoPath: '/repos/big',
      ownerRepo,
      state: 'open',
      limit: 200,
      forceRefresh: true
    })
    ghExecFileAsyncMock.mockReset().mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: '1', hasNextPage: false },
            nodes: [makeIssueNode('big', 10, 'Big issue legacy-needle', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    const liveMiss = await listWorkItems({
      repoPath: '/repos/big',
      query: 'is:issue is:open legacy-needle',
      limit: 12,
      page: 1
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(liveMiss.items.map((item) => item.number)).toEqual([10])

    // Exhausted repo (150 issues, limit: 200) -> complete=true, local search uses 0 gh calls.
    mockPaginatedSearch(all250.slice(0, 150))
    const res150 = await prefetchGitHubRepoIssues({
      repoPath: '/repos/big',
      ownerRepo,
      state: 'open',
      limit: 200,
      forceRefresh: true
    })
    expect(res150.issueCount).toBe(150)
    ghExecFileAsyncMock.mockClear()
    const cachedHit = await listWorkItems({
      repoPath: '/repos/big',
      query: 'is:issue is:open "Big issue #110"',
      limit: 12,
      page: 1
    })
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
    expect(cachedHit.items.map((item) => item.number)).toEqual([110])
  })

  it('uses effective capped page size (100) for completeness on page-1 fetches with limit=200 (r5109006584)', async () => {
    const ownerRepo = { owner: 'acme', repo: 'capped', host: 'github.com' }
    const hundredNodes = Array.from({ length: 100 }, (_, idx) =>
      makeIssueNode('capped', 200 - idx, `Issue #${200 - idx}`, 'OPEN')
    )
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 250,
            pageInfo: { endCursor: 'c100', hasNextPage: true },
            nodes: hundredNodes
          }
        }
      }),
      stderr: ''
    })

    await listIssueWorkItemPage({
      repoPath: '/repos/capped',
      ownerRepo,
      query: parseTaskQuery('is:issue is:open'),
      limit: 200,
      page: 1,
      options: { cwd: '/repos/capped' }
    })
    await store.flush()

    // A filtered query must NOT trust the capped 100-item snapshot as complete!
    ghExecFileAsyncMock.mockReset().mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'c1', hasNextPage: false },
            nodes: [makeIssueNode('capped', 5, 'Older issue #5', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    const filtered = await listIssueWorkItemPage({
      repoPath: '/repos/capped',
      ownerRepo,
      query: parseTaskQuery('is:issue is:open #5'),
      limit: 24,
      page: 1,
      options: { cwd: '/repos/capped' }
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(filtered.map((item) => item.number)).toEqual([5])

    // Returning 99 items (or hasNextPage=false with exact count) marks the snapshot complete.
    const ninetyNineNodes = Array.from({ length: 99 }, (_, idx) =>
      makeIssueNode('capped', 99 - idx, `Small issue #${99 - idx}`, 'OPEN')
    )
    ghExecFileAsyncMock.mockReset().mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 99,
            pageInfo: { endCursor: 'c99', hasNextPage: false },
            nodes: ninetyNineNodes
          }
        }
      }),
      stderr: ''
    })
    await listIssueWorkItemPage({
      repoPath: '/repos/capped',
      ownerRepo,
      query: parseTaskQuery('is:issue is:open'),
      limit: 200,
      page: 1,
      options: { cwd: '/repos/capped' },
      noCache: true
    })
    await store.flush()
    ghExecFileAsyncMock.mockReset()
    const cachedNinetyNine = await listIssueWorkItemPage({
      repoPath: '/repos/capped',
      ownerRepo,
      query: parseTaskQuery('is:issue is:open "Small issue #12"'),
      limit: 24,
      page: 1,
      options: { cwd: '/repos/capped' }
    })
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
    expect(cachedNinetyNine.map((item) => item.number)).toEqual([12])
  })

  it('counts only issues matching requested state on a warm complete state=all fast path (r5109006564)', async () => {
    const ownerRepo = { owner: 'acme', repo: 'mixed', host: 'github.com' }
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 2,
            pageInfo: { endCursor: 'm2', hasNextPage: false },
            nodes: [
              makeIssueNode('mixed', 2, 'Open task', 'OPEN'),
              makeIssueNode('mixed', 1, 'Closed task', 'CLOSED')
            ]
          }
        }
      }),
      stderr: ''
    })
    await prefetchGitHubRepoIssues({
      repoPath: '/repos/mixed',
      ownerRepo,
      state: 'all',
      forceRefresh: true
    })

    ghExecFileAsyncMock.mockClear()
    const openWarm = await prefetchGitHubRepoIssues({
      repoPath: '/repos/mixed',
      ownerRepo,
      state: 'open',
      forceRefresh: false
    })
    expect(openWarm.issueCount).toBe(1)
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('invalidates the GitHub task cache on createIssue fallback-POST warning path (r5109006593)', async () => {
    const ownerRepo = { owner: 'acme', repo: 'warn', host: 'github.com' }
    resolveIssueSourceMock.mockResolvedValue({ source: ownerRepo, fellBack: false })
    resolvePrSourceMock.mockResolvedValue({
      source: ownerRepo,
      originCandidate: ownerRepo,
      upstreamCandidate: null
    })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'w1', hasNextPage: false },
            nodes: [makeIssueNode('warn', 1, 'Existing issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    await prefetchGitHubRepoIssues({
      repoPath: '/repos/warn',
      ownerRepo,
      state: 'open',
      forceRefresh: true
    })

    // Oversized body POST fails -> fallback empty-body POST succeeds -> PATCH body fails (warning path).
    ghExecFileAsyncMock
      .mockReset()
      .mockRejectedValueOnce(
        new Error('Validation Failed: body is too long (maximum is 65536 characters)')
      )
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ number: 2, html_url: 'https://github.com/acme/warn/issues/2' }),
        stderr: ''
      })
      .mockRejectedValueOnce(new Error('HTTP 422 body patch rejected'))

    const created = await createIssue('/repos/warn', 'Big issue', 'x'.repeat(100))
    expect(created).toMatchObject({ ok: true, number: 2 })
    expect('bodySaveWarning' in created && created.bodySaveWarning).toBeTruthy()
    await store.flush()

    // Cache must be invalidated so the next listWorkItems hits live GitHub.
    ghExecFileAsyncMock.mockReset().mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 2,
            pageInfo: { endCursor: 'w2', hasNextPage: false },
            nodes: [
              makeIssueNode('warn', 2, 'Big issue', 'OPEN'),
              makeIssueNode('warn', 1, 'Existing issue', 'OPEN')
            ]
          }
        }
      }),
      stderr: ''
    })
    const listed = await listWorkItems({
      repoPath: '/repos/warn',
      query: 'is:issue is:open',
      limit: 24,
      page: 1
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(listed.items.map((item) => item.number)).toEqual([2, 1])
  })

  it('stamps prefetch fetchedAt at fetch start and drops late prefetch writes after invalidation (r5109006635)', async () => {
    const filePath = join(tempDir, 'prefetch-race-cache.json')
    let clock = 1_700_000_000_000
    const timedStore = new GitHubTaskCacheStore({ filePath, ttlMs: 600_000, now: () => clock })
    _setGitHubTaskCacheStoreForTests(timedStore)
    const ownerRepo = { owner: 'acme', repo: 'in-flight', host: 'github.com' }

    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    ghExecFileAsyncMock.mockImplementationOnce(async () => {
      started.resolve()
      await gate.promise
      clock += 5_000
      return {
        stdout: JSON.stringify({
          data: {
            rateLimit: { cost: 1 },
            r0: {
              issueCount: 1,
              pageInfo: { endCursor: 'c1', hasNextPage: false },
              nodes: [makeIssueNode('in-flight', 1, 'Stale issue', 'OPEN')]
            }
          }
        }),
        stderr: ''
      }
    })

    const prefetchPromise = prefetchGitHubRepoIssues({
      repoPath: '/repos/in-flight',
      ownerRepo,
      state: 'open',
      forceRefresh: true
    })
    await started.promise
    clock += 1_000
    await invalidateGitHubTaskCacheForRepo({ ownerRepo })
    gate.resolve()
    const result = await prefetchPromise
    expect(result.fetchedAt).toBe(1_700_000_000_000)

    // The late prefetch started before invalidation must NOT have repopulated the cache.
    ghExecFileAsyncMock.mockReset().mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'c2', hasNextPage: false },
            nodes: [makeIssueNode('in-flight', 2, 'Live post-mutation issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    resolveIssueSourceMock.mockResolvedValue({ source: ownerRepo, fellBack: false })
    resolvePrSourceMock.mockResolvedValue({
      source: ownerRepo,
      originCandidate: ownerRepo,
      upstreamCandidate: null
    })
    const listed = await listWorkItems({
      repoPath: '/repos/in-flight',
      query: 'is:issue is:open',
      limit: 24,
      page: 1
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(listed.items.map((item) => item.number)).toEqual([2])
  })
})
