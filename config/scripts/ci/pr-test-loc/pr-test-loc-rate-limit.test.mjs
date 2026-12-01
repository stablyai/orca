import { describe, expect, it } from 'vitest'
import {
  GitHubApiError,
  listPullFiles,
  updatePullRequest
} from '../../../../.github/scripts/pr-test-loc-summary.mjs'
import { emptyLocTotals } from '../../../../.github/scripts/pr-test-loc-table.mjs'

const repoArgs = { owner: 'o', repo: 'r', pullNumber: 7, token: 't' }

function githubError(status, message, headers = {}) {
  return new Response(JSON.stringify({ message }), {
    status,
    statusText: status === 403 ? 'Forbidden' : 'Too Many Requests',
    headers
  })
}

function scripted(responses) {
  const calls = []
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push(init?.method ?? 'GET')
      return responses.shift()
    }
  }
}

describe('pr-test-loc GitHub 403 handling', () => {
  it('reports an exhausted primary limit with diagnostics instead of waiting for the hourly reset', async () => {
    const resetSeconds = Math.floor(Date.now() / 1000) + 900
    const { fetchImpl, calls } = scripted([
      githubError(403, 'API rate limit exceeded for installation.', {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-limit': '1000',
        'x-ratelimit-resource': 'core',
        'x-ratelimit-reset': String(resetSeconds),
        'x-github-request-id': 'ABC:123'
      })
    ])
    const sleeps = []

    const error = await listPullFiles({
      ...repoArgs,
      fetchImpl,
      sleepImpl: async (ms) => sleeps.push(ms)
    }).catch((caught) => caught)

    expect(error).toBeInstanceOf(GitHubApiError)
    expect(error.rateLimited).toBe(true)
    expect(error.message).toContain('remaining=0/1000')
    expect(error.message).toContain('request-id=ABC:123')
    expect(calls).toHaveLength(1)
    expect(sleeps).toEqual([])
  })

  it('sits out a short secondary-limit retry-after and then succeeds', async () => {
    const { fetchImpl } = scripted([
      githubError(403, 'You have exceeded a secondary rate limit.', { 'retry-after': '5' }),
      new Response(JSON.stringify([{ filename: 'a.ts', additions: 1, deletions: 0 }]), {
        status: 200
      })
    ])
    const sleeps = []

    const files = await listPullFiles({
      ...repoArgs,
      fetchImpl,
      sleepImpl: async (ms) => sleeps.push(ms)
    })

    expect(files).toHaveLength(1)
    expect(sleeps).toEqual([5000])
  })

  it('skips only a permission 403 on the PR body write; a rate-limited write still surfaces', async () => {
    const pull = () => new Response(JSON.stringify({ body: 'hello' }), { status: 200 })
    const denied = scripted([
      pull(),
      githubError(403, 'Resource not accessible by integration', {
        'x-ratelimit-remaining': '812'
      })
    ])
    await expect(
      updatePullRequest({ ...repoArgs, totals: emptyLocTotals(), fetchImpl: denied.fetchImpl })
    ).resolves.toBe(0)
    expect(denied.calls).toEqual(['GET', 'PATCH'])

    const limited = scripted([
      pull(),
      githubError(429, 'API rate limit exceeded', { 'x-ratelimit-remaining': '0' })
    ])
    await expect(
      updatePullRequest({ ...repoArgs, totals: emptyLocTotals(), fetchImpl: limited.fetchImpl })
    ).rejects.toMatchObject({ rateLimited: true, status: 429 })
  })
})
