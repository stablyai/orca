import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PrefetchGitHubTasksResult } from '#shared/github/work-items/github-task-cache-types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { CLI_COMMAND_NAMES } from '../../main/startup/cli-launch/cli-command-names'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { RuntimeClientError } from '../runtime/connection/types'
import { GITHUB_COMMAND_SPECS } from '../specs/github'
import { GITHUB_HANDLERS, parseGitHubPrefetchArgs, runGitHubPrefetch } from './github'

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

type TestClient = Parameters<typeof runGitHubPrefetch>[0]['client']
type PrefetchCallParams = {
  repos?: string[]
  all?: boolean
  state: 'open' | 'closed' | 'all'
  limit?: number
  forceRefresh: boolean
}

function isPrefetchCallParams(value: unknown): value is PrefetchCallParams {
  return (
    value !== null &&
    typeof value === 'object' &&
    'state' in value &&
    (value.state === 'open' || value.state === 'closed' || value.state === 'all') &&
    'forceRefresh' in value &&
    typeof value.forceRefresh === 'boolean'
  )
}

function makeTestClient(handlers: {
  repoList?: () => Promise<RuntimeRpcSuccess<RpcResultByMethod['repo.list']>>
  prefetch: (params: PrefetchCallParams) => Promise<RuntimeRpcSuccess<PrefetchGitHubTasksResult>>
}): TestClient {
  function call(
    method: 'repo.list',
    params?: Record<string, never>,
    options?: { timeoutMs?: number }
  ): Promise<RuntimeRpcSuccess<RpcResultByMethod['repo.list']>>
  function call(
    method: 'github.prefetchTasks',
    params: PrefetchCallParams,
    options?: { timeoutMs?: number }
  ): Promise<RuntimeRpcSuccess<PrefetchGitHubTasksResult>>
  function call(
    method: 'repo.list' | 'github.prefetchTasks',
    params?: unknown
  ): Promise<
    RuntimeRpcSuccess<RpcResultByMethod['repo.list']> | RuntimeRpcSuccess<PrefetchGitHubTasksResult>
  > {
    if (method === 'repo.list') {
      if (handlers.repoList) {
        return handlers.repoList()
      }
      return Promise.resolve({
        ok: true,
        id: 'repo-list-empty',
        _meta: { runtimeId: 'local' },
        result: { repos: [], repoIconIds: {} }
      })
    }
    if (!isPrefetchCallParams(params)) {
      throw new Error('Unexpected prefetch params in test')
    }
    return handlers.prefetch(params)
  }
  return { call }
}

describe('orca github prefetch CLI command', () => {
  it('registers github prefetch in specs, handlers, and CLI_COMMAND_NAMES', () => {
    expect(CLI_COMMAND_NAMES).toContain('github')
    expect(GITHUB_COMMAND_SPECS.map((spec) => spec.path.join(' '))).toEqual(['github prefetch'])
    expect(Object.keys(GITHUB_HANDLERS)).toEqual(['github prefetch'])
    expect(GITHUB_COMMAND_SPECS[0]?.allowedFlags).toEqual(
      expect.arrayContaining(['repo', 'all', 'state', 'limit', 'json'])
    )
  })

  it('parses --repo, --all, --state, and --limit and rejects invalid combinations', () => {
    expect(
      parseGitHubPrefetchArgs(new Map<string, string | boolean>([['repo', 'stablyai/orca']]))
    ).toEqual({
      repos: ['stablyai/orca'],
      state: 'open'
    })

    expect(
      parseGitHubPrefetchArgs(
        new Map<string, string | boolean>([
          ['repo', `acme/web${REPEATED_FLAG_SEPARATOR}acme/api`],
          ['state', 'closed'],
          ['limit', '150']
        ])
      )
    ).toEqual({
      repos: ['acme/web', 'acme/api'],
      state: 'closed',
      limit: 150
    })

    expect(
      parseGitHubPrefetchArgs(
        new Map<string, string | boolean>([
          ['all', true],
          ['state', 'all']
        ])
      )
    ).toEqual({
      all: true,
      state: 'all'
    })

    expect(() => parseGitHubPrefetchArgs(new Map())).toThrow(/--repo.*--all|--all.*--repo/i)
    expect(() =>
      parseGitHubPrefetchArgs(
        new Map<string, string | boolean>([
          ['all', true],
          ['repo', 'stablyai/orca']
        ])
      )
    ).toThrow(/not both/i)
    expect(() =>
      parseGitHubPrefetchArgs(
        new Map<string, string | boolean>([
          ['all', true],
          ['state', 'merged']
        ])
      )
    ).toThrow(/open, closed, or all/i)
    expect(() =>
      parseGitHubPrefetchArgs(
        new Map<string, string | boolean>([
          ['all', true],
          ['limit', '9999']
        ])
      )
    ).toThrow(/500/)
  })

  it('calls github.prefetchTasks, prints --json output, and sets exitCode=1 on partial failure', async () => {
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    const calls: unknown[] = []

    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([
        ['repo', `acme/good${REPEATED_FLAG_SEPARATOR}acme/bad`],
        ['state', 'all']
      ]),
      json: true,
      client: makeTestClient({
        prefetch: async (params) => {
          calls.push(params)
          return {
            ok: true,
            id: 'req-1',
            _meta: { runtimeId: 'local' },
            result: {
              state: 'all',
              prefetchedRepos: 1,
              skippedRepos: 0,
              failedRepos: 1,
              totalIssues: 42,
              repos: [
                {
                  ownerRepo: { owner: 'acme', repo: 'good', host: 'github.com' },
                  state: 'all',
                  status: 'prefetched',
                  issueCount: 42,
                  fetchedAt: 1_700_000_000_000
                },
                {
                  ownerRepo: { owner: 'acme', repo: 'bad', host: 'github.com' },
                  state: 'all',
                  status: 'failed',
                  issueCount: 0,
                  error: 'HTTP 403 Forbidden'
                }
              ]
            }
          }
        }
      })
    })

    expect(calls).toEqual([{ repos: ['acme/good', 'acme/bad'], state: 'all', forceRefresh: true }])
    const payload = JSON.parse(printed.join('\n'))
    expect(payload.result.prefetchedRepos).toBe(1)
    expect(payload.result.failedRepos).toBe(1)
    expect(payload.result.totalIssues).toBe(42)
    expect(process.exitCode).toBe(1)
  })

  it('formats plain-text output for --all without setting failure exit code when all repos succeed', async () => {
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    const calls: unknown[] = []

    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([['all', true]]),
      json: false,
      client: makeTestClient({
        repoList: async () => ({
          ok: true,
          id: 'req-list',
          _meta: { runtimeId: 'local' },
          result: {
            repos: [
              {
                id: 'r1',
                displayName: 'orca',
                path: '/repos/orca',
                badgeColor: '#000',
                addedAt: 1
              },
              {
                id: 'r2',
                displayName: 'scratch',
                path: '/repos/scratch',
                kind: 'folder',
                badgeColor: '#000',
                addedAt: 2
              }
            ],
            repoIconIds: {}
          }
        }),
        prefetch: async (params) => {
          calls.push(params)
          return {
            ok: true,
            id: 'req-2',
            _meta: { runtimeId: 'local' },
            result: {
              state: 'open',
              prefetchedRepos: 1,
              skippedRepos: 1,
              failedRepos: 0,
              totalIssues: 12,
              repos: [
                {
                  ownerRepo: { owner: 'stablyai', repo: 'orca', host: 'github.com' },
                  state: 'open',
                  status: 'prefetched',
                  issueCount: 12,
                  fetchedAt: 1_700_000_000_000
                },
                {
                  repoName: 'scratch',
                  ownerRepo: null,
                  state: 'open',
                  status: 'skipped',
                  issueCount: 0
                }
              ]
            }
          }
        }
      })
    })

    expect(calls).toEqual([{ repos: ['id:r1', 'id:r2'], state: 'open', forceRefresh: true }])
    const output = printed.join('\n')
    expect(output).toContain('prefetched\tstablyai/orca\t12 issues (open)')
    expect(output).toContain('skipped\tscratch\tno GitHub repository')
    expect(output).toContain('Summary: 1 prefetched (12 issues), 1 skipped, 0 failed.')
    expect(process.exitCode).toBeUndefined()
  })

  it('reports a clean incompatible_runtime error when an older host lacks github.prefetchTasks', async () => {
    await expect(
      runGitHubPrefetch({
        flags: new Map<string, string | boolean>([['all', true]]),
        json: false,
        client: makeTestClient({
          prefetch: async () => {
            throw new RuntimeClientError('method_not_found', 'Unknown method: github.prefetchTasks')
          }
        })
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
  })

  it('splits large --all and explicit --repo batches into bounded prefetch RPC chunks and merges results (r5109006558)', async () => {
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    const allChunks: string[][] = []
    const twelveRepos = Array.from({ length: 12 }, (_, i) => ({
      id: `repo-${i + 1}`,
      displayName: `repo-${i + 1}`,
      path: `/repos/repo-${i + 1}`,
      badgeColor: '#000',
      addedAt: i + 1
    }))

    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([
        ['all', true],
        ['state', 'open']
      ]),
      json: true,
      client: makeTestClient({
        repoList: async () => ({
          ok: true,
          id: 'req-list-12',
          _meta: { runtimeId: 'local' },
          result: { repos: twelveRepos, repoIconIds: {} }
        }),
        prefetch: async (params) => {
          const batch = params.repos ?? []
          allChunks.push(batch)
          return {
            ok: true,
            id: `req-all-${allChunks.length}`,
            _meta: { runtimeId: 'local' },
            result: {
              state: 'open',
              prefetchedRepos: batch.length,
              skippedRepos: 0,
              failedRepos: 0,
              totalIssues: batch.length * 4,
              repos: batch.map((selector) => ({
                repoId: selector.replace(/^id:/, ''),
                ownerRepo: {
                  owner: 'acme',
                  repo: selector.replace(/^id:/, ''),
                  host: 'github.com'
                },
                state: 'open',
                status: 'prefetched',
                issueCount: 4,
                fetchedAt: 1_700_000_000_000
              }))
            }
          }
        }
      })
    })

    expect(allChunks).toHaveLength(3)
    expect(allChunks.map((chunk) => chunk.length)).toEqual([5, 5, 2])
    const allPayload = JSON.parse(printed.join('\n'))
    expect(allPayload.result.prefetchedRepos).toBe(12)
    expect(allPayload.result.totalIssues).toBe(48)
    expect(allPayload.result.repos).toHaveLength(12)
    expect(process.exitCode).toBeUndefined()

    // Explicit --repo batch > chunk size also splits cleanly.
    printed.length = 0
    const explicitChunks: string[][] = []
    const sevenRepos = Array.from({ length: 7 }, (_, i) => `acme/repo-${i + 1}`)
    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([
        ['repo', sevenRepos.join(REPEATED_FLAG_SEPARATOR)],
        ['state', 'open']
      ]),
      json: true,
      client: makeTestClient({
        prefetch: async (params) => {
          const batch = params.repos ?? []
          explicitChunks.push(batch)
          return {
            ok: true,
            id: `req-exp-${explicitChunks.length}`,
            _meta: { runtimeId: 'local' },
            result: {
              state: 'open',
              prefetchedRepos: batch.length,
              skippedRepos: 0,
              failedRepos: 0,
              totalIssues: batch.length * 3,
              repos: batch.map((slug) => {
                const [owner, repo] = slug.split('/')
                return {
                  ownerRepo: { owner: owner ?? 'acme', repo: repo ?? slug, host: 'github.com' },
                  state: 'open',
                  status: 'prefetched',
                  issueCount: 3,
                  fetchedAt: 1_700_000_000_000
                }
              })
            }
          }
        }
      })
    })

    expect(explicitChunks).toHaveLength(2)
    expect(explicitChunks.map((chunk) => chunk.length)).toEqual([5, 2])
    expect(explicitChunks.flat()).toEqual(sevenRepos)
    const expPayload = JSON.parse(printed.join('\n'))
    expect(expPayload.result.prefetchedRepos).toBe(7)
    expect(expPayload.result.totalIssues).toBe(21)
  })

  it('prints already-completed chunk results alongside failed entries when a later chunk hits runtime_timeout (r5109006558)', async () => {
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    const sevenRepos = Array.from({ length: 7 }, (_, i) => `acme/repo-${i + 1}`)
    let callIndex = 0

    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([
        ['repo', sevenRepos.join(REPEATED_FLAG_SEPARATOR)],
        ['state', 'open']
      ]),
      json: false,
      client: makeTestClient({
        prefetch: async (params) => {
          callIndex += 1
          const batch = params.repos ?? []
          if (callIndex > 1) {
            throw new RuntimeClientError('runtime_timeout', 'Timed out waiting for runtime reply')
          }
          return {
            ok: true,
            id: `req-${callIndex}`,
            _meta: { runtimeId: 'local' },
            result: {
              state: 'open',
              prefetchedRepos: batch.length,
              skippedRepos: 0,
              failedRepos: 0,
              totalIssues: batch.length * 2,
              repos: batch.map((slug) => {
                const [owner, repo] = slug.split('/')
                return {
                  ownerRepo: { owner: owner ?? 'acme', repo: repo ?? slug, host: 'github.com' },
                  state: 'open',
                  status: 'prefetched',
                  issueCount: 2,
                  fetchedAt: 1_700_000_000_000
                }
              })
            }
          }
        }
      })
    })

    const output = printed.join('\n')
    expect(output).toContain('prefetched\tacme/repo-1\t2 issues (open)')
    expect(output).toContain('failed\tacme/repo-6\tTimed out waiting for runtime reply')
    expect(output).toContain('failed\tacme/repo-7\tTimed out waiting for runtime reply')
    expect(output).toContain('Summary: 5 prefetched (10 issues), 0 skipped, 2 failed.')
    expect(process.exitCode).toBe(1)
  })
})
