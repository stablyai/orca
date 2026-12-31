import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLI_COMMAND_NAMES } from '../../main/startup/cli-launch/cli-command-names'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { RuntimeClientError } from '../runtime/connection/types'
import { GITHUB_COMMAND_SPECS } from '../specs/github'
import { GITHUB_HANDLERS, parseGitHubPrefetchArgs, runGitHubPrefetch } from './github'

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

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
    const calls: { method: string; params: unknown }[] = []

    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([
        ['repo', `acme/good${REPEATED_FLAG_SEPARATOR}acme/bad`],
        ['state', 'all']
      ]),
      json: true,
      client: {
        call: async (method, params) => {
          calls.push({ method, params })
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
      }
    })

    expect(calls).toEqual([
      {
        method: 'github.prefetchTasks',
        params: { repos: ['acme/good', 'acme/bad'], state: 'all', forceRefresh: true }
      }
    ])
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
    const calls: { method: string; params: unknown }[] = []

    await runGitHubPrefetch({
      flags: new Map<string, string | boolean>([['all', true]]),
      json: false,
      client: {
        call: async (method, params) => {
          calls.push({ method, params })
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
      }
    })

    expect(calls).toEqual([
      {
        method: 'github.prefetchTasks',
        params: { all: true, state: 'open', forceRefresh: true }
      }
    ])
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
        client: {
          call: async () => {
            throw new RuntimeClientError('method_not_found', 'Unknown method: github.prefetchTasks')
          }
        }
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
  })
})
