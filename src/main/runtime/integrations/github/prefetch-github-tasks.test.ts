import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'
import type * as GitHubApiRepository from '../../../github/repositories/github-api-repository'
import type * as WorkItemListRequest from '../../../github/client/list/work-item-list-request'
import { listWorkItems } from '../../../github/client/list/list-work-items'
import { WORK_ITEM_SEARCH_CACHE_MS } from '../../../github/client/list/work-item-search-batch'
import {
  _setGitHubTaskCacheStoreForTests,
  getDefaultGitHubTaskCacheStore,
  GitHubTaskCacheStore
} from '../../../github/work-item-cache/github-task-cache-store'
import { teammateMethodClass } from '../../../bots/team-share/teammate-rules'
import { prefetchGitHubTasks } from './prefetch-github-tasks'

const {
  ghExecFileAsyncMock,
  resolveIssueSourceMock,
  resolvePrSourceMock,
  isTaskRepositoryIneligibleMock,
  isGitHubHostAuthenticatedMock
} = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  resolveIssueSourceMock: vi.fn(),
  resolvePrSourceMock: vi.fn(),
  isTaskRepositoryIneligibleMock: vi.fn(),
  isGitHubHostAuthenticatedMock: vi.fn()
}))

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

vi.mock('../../../github/repositories/github-api-repository', async (importOriginal) => {
  const original = await importOriginal<typeof GitHubApiRepository>()
  return {
    ...original,
    resolveIssueGitHubApiRepositorySource: resolveIssueSourceMock
  }
})

vi.mock('../../../github/repositories/github-enterprise-repository', () => ({
  isGitHubHostAuthenticated: isGitHubHostAuthenticatedMock
}))

vi.mock('../../../github/client/list/work-item-list-request', async (importOriginal) => {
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

function makeRepo(id: string, name: string, path: string, kind: 'git' | 'folder' = 'git'): Repo {
  return {
    id,
    displayName: name,
    path,
    kind,
    badgeColor: '#3b82f6',
    addedAt: 1_700_000_000_000
  }
}

describe('prefetchGitHubTasks host RPC orchestration and warm cache serving', () => {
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
    tempDir = await mkdtemp(join(tmpdir(), 'orca-prefetch-gh-tasks-'))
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
    isGitHubHostAuthenticatedMock.mockReset()
    isTaskRepositoryIneligibleMock.mockResolvedValue(false)
    isGitHubHostAuthenticatedMock.mockResolvedValue(true)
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

  it('warms persistent cache via --all, skips folder repos, and serves fast local fuzzy searches without extra gh calls', async () => {
    const repoAlpha = makeRepo('repo-a', 'alpha', '/repos/alpha')
    const folderRepo = makeRepo('repo-folder', 'notes', '/repos/notes', 'folder')
    resolveIssueSourceMock.mockImplementation(async (repoPath: string) => ({
      source:
        repoPath === '/repos/alpha' ? { owner: 'acme', repo: 'alpha', host: 'github.com' } : null,
      fellBack: false
    }))
    resolvePrSourceMock.mockImplementation(async (repoPath: string) => {
      const source =
        repoPath === '/repos/alpha' ? { owner: 'acme', repo: 'alpha', host: 'github.com' } : null
      return { source, originCandidate: source, upstreamCandidate: null }
    })
    ghExecFileAsyncMock.mockResolvedValue({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 2,
            pageInfo: { endCursor: 'c2', hasNextPage: false },
            nodes: [
              makeIssueNode('alpha', 55, 'Speed up fuzzy search across GitHub projects', 'OPEN'),
              makeIssueNode('alpha', 12, 'Update sidebar dark mode tokens', 'OPEN')
            ]
          }
        }
      }),
      stderr: ''
    })

    const result = await prefetchGitHubTasks(
      {
        listRepos: () => [repoAlpha, folderRepo],
        resolveRepo: async (selector) => {
          if (selector === 'id:repo-a') {
            return repoAlpha
          }
          throw new Error(`Not found: ${JSON.stringify(selector)}`)
        },
        getLocalGitArgs: () => []
      },
      { all: true, state: 'open' }
    )

    expect(result.prefetchedRepos).toBe(1)
    expect(result.skippedRepos).toBe(1)
    expect(result.failedRepos).toBe(0)
    expect(result.totalIssues).toBe(2)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)

    // Subsequent fuzzy search hits the persistent local cache with zero gh calls!
    ghExecFileAsyncMock.mockClear()
    const search = await listWorkItems({
      repoPath: '/repos/alpha',
      query: 'is:issue is:open fuzzy projects',
      limit: 12,
      page: 1
    })
    expect(search.items.map((item) => item.number)).toEqual([55])
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('reports partial failures without poisoning succeeded repos or overwriting prior cached issues', async () => {
    const repoGood = makeRepo('repo-good', 'good', '/repos/good')
    const repoFlaky = makeRepo('repo-flaky', 'flaky', '/repos/flaky')
    resolveIssueSourceMock.mockImplementation(async (repoPath: string) => ({
      source:
        repoPath === '/repos/good'
          ? { owner: 'acme', repo: 'good', host: 'github.com' }
          : { owner: 'acme', repo: 'flaky', host: 'github.com' },
      fellBack: false
    }))
    resolvePrSourceMock.mockImplementation(async (repoPath: string) => {
      const source =
        repoPath === '/repos/good'
          ? { owner: 'acme', repo: 'good', host: 'github.com' }
          : { owner: 'acme', repo: 'flaky', host: 'github.com' }
      return { source, originCandidate: source, upstreamCandidate: null }
    })

    // First prefetch warms flaky repo successfully.
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'c1', hasNextPage: false },
            nodes: [makeIssueNode('flaky', 88, 'Previously cached flaky issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    const deps = {
      listRepos: () => [repoGood, repoFlaky],
      resolveRepo: async (selector: RuntimeRepoSelector) => {
        const text = typeof selector === 'string' ? selector : selector.selector
        if (text.includes('good')) {
          return repoGood
        }
        if (text.includes('flaky')) {
          return repoFlaky
        }
        throw new Error(`Not found: ${text}`)
      },
      getLocalGitArgs: (): [] => []
    }
    const warm = await prefetchGitHubTasks(deps, { repos: ['acme/flaky'], state: 'open' })
    expect(warm.prefetchedRepos).toBe(1)

    // Second prefetch: good succeeds, flaky fails on both GraphQL and REST.
    ghExecFileAsyncMock.mockImplementation(
      async (_args: string[], options?: { cwd?: string; stdin?: string }) => {
        if (options?.cwd === '/repos/good' || options?.stdin?.includes('acme/good')) {
          return {
            stdout: JSON.stringify({
              data: {
                rateLimit: { cost: 1 },
                r0: {
                  issueCount: 1,
                  pageInfo: { endCursor: 'g1', hasNextPage: false },
                  nodes: [makeIssueNode('good', 7, 'Healthy repo issue', 'OPEN')]
                }
              }
            }),
            stderr: ''
          }
        }
        throw new Error('HTTP 503 Service Unavailable')
      }
    )

    const partial = await prefetchGitHubTasks(deps, {
      repos: ['acme/good', 'acme/flaky'],
      state: 'open'
    })
    expect(partial.prefetchedRepos).toBe(1)
    expect(partial.failedRepos).toBe(1)
    expect(partial.repos.find((entry) => entry.ownerRepo?.repo === 'good')?.status).toBe(
      'prefetched'
    )
    const failedEntry = partial.repos.find((entry) => entry.ownerRepo?.repo === 'flaky')
    expect(failedEntry?.status).toBe('failed')
    expect(failedEntry?.error).toContain('503')

    // Prior cached issue for flaky repo was NOT poisoned or erased!
    ghExecFileAsyncMock.mockClear()
    const flakySearch = await listWorkItems({
      repoPath: '/repos/flaky',
      query: 'is:issue is:open previously cached',
      limit: 12,
      page: 1
    })
    expect(flakySearch.items.map((item) => item.number)).toEqual([88])
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()

    // Ensure WORK_ITEM_SEARCH_CACHE_MS stays imported/consistent if needed
    expect(WORK_ITEM_SEARCH_CACHE_MS).toBeGreaterThan(0)
  })

  it('bypasses warm cache on noCache=true refresh and preserves cached issues if live refresh fails', async () => {
    const repoAlpha = makeRepo('repo-a', 'alpha', '/repos/alpha')
    resolveIssueSourceMock.mockResolvedValue({
      source: { owner: 'acme', repo: 'alpha', host: 'github.com' },
      fellBack: false
    })
    resolvePrSourceMock.mockResolvedValue({
      source: { owner: 'acme', repo: 'alpha', host: 'github.com' },
      originCandidate: { owner: 'acme', repo: 'alpha', host: 'github.com' },
      upstreamCandidate: null
    })

    // Warm the cache via prefetch.
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'c1', hasNextPage: false },
            nodes: [makeIssueNode('alpha', 10, 'Initial cached issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    await prefetchGitHubTasks(
      {
        listRepos: () => [repoAlpha],
        resolveRepo: async () => repoAlpha,
        getLocalGitArgs: () => []
      },
      { repos: ['acme/alpha'], state: 'open' }
    )

    // Forced refresh fails on network error — must not poison existing cached issue.
    ghExecFileAsyncMock.mockRejectedValue(new Error('HTTP 502 Bad Gateway'))
    await expect(
      listWorkItems({
        repoPath: '/repos/alpha',
        query: 'is:issue is:open',
        limit: 24,
        page: 1,
        noCache: true
      })
    ).rejects.toThrow(/502/)

    // Subsequent non-forced read still returns the intact cached issue without hitting gh.
    ghExecFileAsyncMock.mockClear()
    const afterFailure = await listWorkItems({
      repoPath: '/repos/alpha',
      query: 'is:issue is:open initial',
      limit: 24,
      page: 1
    })
    expect(afterFailure.items.map((item) => item.number)).toEqual([10])
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()

    // Forced refresh succeeds with updated title — updates persistent cache.
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'c2', hasNextPage: false },
            nodes: [makeIssueNode('alpha', 11, 'Brand new refreshed issue', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    const refreshed = await listWorkItems({
      repoPath: '/repos/alpha',
      query: 'is:issue is:open',
      limit: 24,
      page: 1,
      noCache: true
    })
    expect(refreshed.items.map((item) => item.number)).toEqual([11])
    await store.flush()

    ghExecFileAsyncMock.mockClear()
    const warmUpdated = await listWorkItems({
      repoPath: '/repos/alpha',
      query: 'is:issue is:open brand new',
      limit: 24,
      page: 1
    })
    expect(warmUpdated.items.map((item) => item.number)).toEqual([11])
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('isolates repair-required getLocalGitArgs throws inside per-repo error handling (r5109006641)', async () => {
    const brokenRepo = makeRepo('repo-broken', 'broken', '/repos/broken')
    const healthyRepo = makeRepo('repo-healthy', 'healthy', '/repos/healthy')
    resolveIssueSourceMock.mockImplementation(async (repoPath: string) => ({
      source:
        repoPath === '/repos/healthy'
          ? { owner: 'acme', repo: 'healthy', host: 'github.com' }
          : null,
      fellBack: false
    }))
    ghExecFileAsyncMock.mockResolvedValue({
      stdout: JSON.stringify({
        data: {
          rateLimit: { cost: 1 },
          r0: {
            issueCount: 1,
            pageInfo: { endCursor: 'h1', hasNextPage: false },
            nodes: [makeIssueNode('healthy', 1, 'Healthy task', 'OPEN')]
          }
        }
      }),
      stderr: ''
    })
    const deps = {
      listRepos: () => [brokenRepo, healthyRepo],
      resolveRepo: async (selector: RuntimeRepoSelector) => {
        const text = typeof selector === 'string' ? selector : selector.selector
        if (text === 'id:repo-broken') {
          return brokenRepo
        }
        throw new Error(`Not found: ${text}`)
      },
      getLocalGitArgs: (repo: Repo): [] => {
        if (repo.id === 'repo-broken') {
          throw new Error('Project runtime requires repair before git commands can run.')
        }
        return []
      }
    }

    const allRes = await prefetchGitHubTasks(deps, { all: true, state: 'open' })
    expect(allRes.prefetchedRepos).toBe(1)
    expect(allRes.failedRepos).toBe(1)
    expect(allRes.repos.find((r) => r.repoId === 'repo-broken')?.error).toMatch(/repair/i)

    const slugRes = await prefetchGitHubTasks(deps, { repos: ['acme/healthy'], state: 'open' })
    expect(slugRes.prefetchedRepos).toBe(1)
    expect(slugRes.failedRepos).toBe(0)
  })

  it('refuses teammate RPC admission for github.prefetchTasks so teammates cannot enumerate all repos (r5109006646)', () => {
    expect(teammateMethodClass('github.prefetchTasks')).toBe('refused')
  })
})
