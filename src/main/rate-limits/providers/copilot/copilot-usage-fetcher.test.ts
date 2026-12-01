import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { expect, it } from 'vitest'
import type { CopilotCliUserRead } from './copilot-cli-user-cache'
import { fetchCopilotRateLimits, type FetchCopilotRateLimitsOptions } from './copilot-usage-fetcher'

const OBSERVED_AT = 1_650_000_000_000
const POLLED_AT = 1_700_000_000_000

function cliCache(
  configLogin: string | null,
  payload: unknown,
  retrievedAt: number | null = OBSERVED_AT
): CopilotCliUserRead {
  return { payload, configLogin, retrievedAt, configRead: 'ok' }
}

const FIXTURE = {
  login: 'gh-user',
  copilot_plan: 'individual',
  quota_reset_date: '2026-12-01',
  quota_snapshots: {
    chat: { remaining: 200, entitlement: 200, percent_remaining: 100, unlimited: false },
    completions: { remaining: 2000, entitlement: 2000, percent_remaining: 100, unlimited: false },
    premium_interactions: { remaining: 0, entitlement: 0, percent_remaining: 0, unlimited: false }
  }
}

function harness(outcome: ProcessResult): {
  options: FetchCopilotRateLimitsOptions
  calls: ProcessSpec[]
} {
  const calls: ProcessSpec[] = []
  return {
    calls,
    options: {
      runCommand: async (spec) => {
        calls.push(spec)
        return outcome
      },
      resolveCommand: async () => 'gh',
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      resolveCwd: () => 'C:/tmp',
      now: () => POLLED_AT,
      readUser: async () => null
    }
  }
}

it('reads Copilot quotas through gh api without a live call', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(FIXTURE),
    stderr: '',
    timedOut: false
  })

  const result = await fetchCopilotRateLimits(options)

  expect(calls[0]).toMatchObject({
    program: 'gh',
    args: ['api', '/copilot_internal/user'],
    timeoutMs: 10_000
  })
  expect(result.status).toBe('ok')
  expect(result.planType).toBe('individual')
  expect(result.usageMetadata?.copilotLogin).toBe('gh-user')
  expect(result.buckets?.map((bucket) => bucket.name)).toEqual(['Chat', 'Completions'])
  expect(result.session).toMatchObject({ usedPercent: 0, resetsAt: Date.parse('2026-12-01') })
  expect(result.error).toBeNull()
  expect(result.updatedAt).toBe(POLLED_AT)
})

it('uses the Copilot CLI account instead of a different gh login', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(FIXTURE),
    stderr: '',
    timedOut: false
  })

  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () =>
      cliCache('cli-user', {
        login: 'cli-user',
        copilot_plan: 'business',
        quota_reset_date: '2026-12-01',
        quota_snapshots: {
          premium_interactions: {
            entitlement: 6500,
            remaining: 440,
            percent_remaining: 6.7,
            unlimited: false
          },
          chat: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true },
          completions: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true }
        }
      })
  })

  expect(calls).toEqual([])
  expect(result.updatedAt).toBe(OBSERVED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
  expect(result.buckets?.map((bucket) => bucket.name)).toEqual(['AIC', 'Chat', 'Completions'])
  expect(result.session).toMatchObject({ usedPercent: 93.3 })
})

it('stays unavailable when gh is missing or signed out', async () => {
  const { calls, options } = harness({
    code: 1,
    signal: null,
    stdout: '',
    stderr: 'run gh auth login',
    timedOut: false
  })
  const missing = await fetchCopilotRateLimits({
    ...options,
    resolveCommand: async () => null
  })
  expect(missing).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'cli-unavailable' }
  })
  expect(calls).toEqual([])

  const signedOut = await fetchCopilotRateLimits(options)
  expect(signedOut).toMatchObject({
    status: 'unavailable',
    error: 'Not signed in to GitHub — run `gh auth login`',
    usageMetadata: { failureKind: 'missing-credentials' }
  })
})

const GH_WITH_AIC = {
  ...FIXTURE,
  login: 'gh-user',
  quota_snapshots: {
    ...FIXTURE.quota_snapshots,
    premium_interactions: {
      remaining: 100,
      entitlement: 200,
      percent_remaining: 50,
      unlimited: false
    }
  }
}

it('does not show a different gh account when a Copilot CLI login is set', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(GH_WITH_AIC),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () => cliCache('cli-user', null, null)
  })
  expect(calls).toHaveLength(1)
  expect(result.status).toBe('unavailable')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.buckets).toBeUndefined()
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
})

it('accepts gh when that login is the configured Copilot CLI login', async () => {
  const { options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify({ ...GH_WITH_AIC, login: 'cli-user' }),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () => cliCache('cli-user', null, null)
  })
  expect(result.status).toBe('ok')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
  expect(result.buckets?.map((bucket) => bucket.name)).toContain('AIC')
})

it('does not publish an expired CLI window as a current reading', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(FIXTURE),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () =>
      cliCache(
        null,
        {
          login: 'cli-user',
          quota_reset_date: '2020-01-01',
          quota_snapshots: {
            premium_interactions: {
              entitlement: 6500,
              remaining: 440,
              percent_remaining: 6.7,
              unlimited: false
            }
          }
        },
        Date.parse('2021-01-01T00:00:00.000Z')
      )
  })
  expect(calls).toHaveLength(1)
  expect(result.status).toBe('ok')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('gh-user')
  expect(result.session?.usedPercent).toBe(0)
  expect(result.buckets?.map((bucket) => bucket.name)).toEqual(['Chat', 'Completions'])
})

it('stays unavailable when the only windows have already reset', async () => {
  const { options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify({ ...FIXTURE, quota_reset_date: '2020-01-01' }),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits(options)
  expect(result.status).toBe('unavailable')
  expect(result.buckets).toBeUndefined()
})

it('does not treat a selected Chat-only cache entry as the AIC reading that skips gh', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copilot-chat-only-'))
  const home = join(root, 'home')
  const cache = join(root, 'cache')
  await mkdir(home)
  await mkdir(cache)
  await writeFile(
    join(home, 'config.json'),
    JSON.stringify({ lastLoggedInUser: { login: 'cli-user' } })
  )
  await writeFile(
    join(cache, 'copilot-user-cache.json'),
    JSON.stringify({
      copilotUserCache: {
        'cli-user': {
          retrievedAt: new Date(OBSERVED_AT).toISOString(),
          response: {
            login: 'cli-user',
            quota_reset_date: '2026-12-01',
            quota_snapshots: {
              chat: { entitlement: 100, remaining: 40, percent_remaining: 40, unlimited: false }
            }
          }
        }
      }
    })
  )
  const previousHome = process.env.COPILOT_HOME
  const previousCache = process.env.COPILOT_CACHE_HOME
  process.env.COPILOT_HOME = home
  process.env.COPILOT_CACHE_HOME = cache
  try {
    const { calls, options } = harness({
      code: 0,
      signal: null,
      stdout: JSON.stringify({ ...GH_WITH_AIC, login: 'cli-user' }),
      stderr: '',
      timedOut: false
    })
    const result = await fetchCopilotRateLimits({ ...options, readUser: undefined })
    expect(calls).toHaveLength(1)
    expect(result.updatedAt).toBe(POLLED_AT)
    expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
    expect(result.buckets?.map((bucket) => bucket.name)).toContain('AIC')
  } finally {
    if (previousHome === undefined) {
      delete process.env.COPILOT_HOME
    } else {
      process.env.COPILOT_HOME = previousHome
    }
    if (previousCache === undefined) {
      delete process.env.COPILOT_CACHE_HOME
    } else {
      process.env.COPILOT_CACHE_HOME = previousCache
    }
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps the CLI Chat reading when gh belongs to a different login', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(GH_WITH_AIC),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () =>
      cliCache('cli-user', {
        login: 'cli-user',
        quota_reset_date: '2026-12-01',
        quota_snapshots: {
          chat: { entitlement: 100, remaining: 40, percent_remaining: 40, unlimited: false }
        }
      })
  })
  expect(calls).toHaveLength(1)
  expect(result.status).toBe('ok')
  expect(result.updatedAt).toBe(OBSERVED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
  expect(result.buckets?.map((bucket) => bucket.name)).toEqual(['Chat'])
})

it('records the CLI login it tried when the fallback cannot run', async () => {
  const { options } = harness({
    code: 1,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    resolveCommand: async () => null,
    readUser: async () => cliCache('next-user', null, null)
  })
  expect(result).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'cli-unavailable', copilotLogin: 'next-user' }
  })
})

it('does not ask gh when config.json cannot be read or parsed', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(GH_WITH_AIC),
    stderr: '',
    timedOut: false
  })
  const unread = await fetchCopilotRateLimits({
    ...options,
    readUser: async () => ({
      payload: null,
      configLogin: null,
      retrievedAt: null,
      configRead: 'read-error'
    })
  })
  const unparsed = await fetchCopilotRateLimits({
    ...options,
    readUser: async () => ({
      payload: { login: 'cli-user' },
      configLogin: 'cli-user',
      retrievedAt: OBSERVED_AT,
      configRead: 'parse-error'
    })
  })
  expect(calls).toEqual([])
  expect(unread.usageMetadata?.copilotLogin).toBeUndefined()
  expect(unparsed.usageMetadata?.copilotLogin).toBeUndefined()
  expect(unread).toMatchObject({
    status: 'error',
    error: 'Copilot config.json could not be read',
    usageMetadata: { failureKind: 'usage-unavailable' }
  })
  expect(unparsed).toMatchObject({
    status: 'error',
    error: 'Copilot config.json could not be parsed'
  })
})

it('drops a cache window that reset after it was stored and before this poll', async () => {
  const retrievedAt = Date.parse('2020-06-01T00:00:00.000Z')
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(FIXTURE),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () =>
      cliCache(
        null,
        {
          login: 'cli-user',
          quota_reset_date: '2022-06-01',
          quota_snapshots: {
            premium_interactions: {
              entitlement: 6500,
              remaining: 440,
              percent_remaining: 6.7,
              unlimited: false
            }
          }
        },
        retrievedAt
      )
  })
  expect(calls).toHaveLength(1)
  expect(result.status).toBe('ok')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.updatedAt).not.toBe(retrievedAt)
  expect(result.usageMetadata?.copilotLogin).toBe('gh-user')
})

it('does not publish a cache entry that has no retrieval time', async () => {
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(GH_WITH_AIC),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () =>
      cliCache(
        'cli-user',
        {
          login: 'cli-user',
          quota_reset_date: '2026-12-01',
          quota_snapshots: {
            premium_interactions: {
              entitlement: 6500,
              remaining: 440,
              percent_remaining: 6.7,
              unlimited: false
            }
          }
        },
        null
      )
  })
  expect(calls).toHaveLength(1)
  expect(result.status).toBe('unavailable')
  expect(result.buckets).toBeUndefined()
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
})

function chatCache(resetAt: number): CopilotCliUserRead {
  return cliCache('cli-user', {
    login: 'cli-user',
    quota_reset_date: new Date(resetAt).toISOString(),
    quota_snapshots: {
      chat: { entitlement: 100, remaining: 40, percent_remaining: 40, unlimited: false }
    }
  })
}

it('does not publish a cache bucket that expires while gh is still unresolved', async () => {
  let clock = POLLED_AT
  const resetAt = POLLED_AT + 5_000
  const { calls, options } = harness({
    code: 1,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    now: () => clock,
    resolveCommand: async () => {
      clock = resetAt + 1
      return null
    },
    readUser: async () => chatCache(resetAt)
  })
  expect(calls).toEqual([])
  expect(result.status).not.toBe('ok')
  expect(result.buckets).toBeUndefined()
  expect(result.session).toBeNull()
})

it('keeps an unexpired cache bucket when gh fails after the wait', async () => {
  let clock = POLLED_AT
  const resetAt = POLLED_AT + 60_000
  const { calls, options } = harness({
    code: 1,
    signal: null,
    stdout: '',
    stderr: 'copilot request failed',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    now: () => clock,
    resolveCommand: async () => {
      clock = POLLED_AT + 1_000
      return 'gh'
    },
    readUser: async () => chatCache(resetAt)
  })
  expect(calls).toHaveLength(1)
  expect(result.status).toBe('ok')
  expect(result.updatedAt).toBe(OBSERVED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
  expect(result.buckets?.map((bucket) => bucket.name)).toEqual(['Chat'])
})

const CURRENT_AIC = {
  login: 'cli-user',
  copilot_plan: 'business',
  quota_reset_date: '2026-12-01',
  quota_snapshots: {
    premium_interactions: {
      entitlement: 6500,
      remaining: 440,
      percent_remaining: 6.7,
      unlimited: false
    }
  }
}

it('returns cancellation when the cache read aborts before a current AIC hit', async () => {
  const controller = new AbortController()
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(GH_WITH_AIC),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    signal: controller.signal,
    readUser: async () => {
      controller.abort()
      return cliCache('cli-user', CURRENT_AIC)
    }
  })
  expect(calls).toEqual([])
  expect(result.status).toBe('error')
  expect(result.error).toBe('Copilot usage refresh was cancelled.')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.buckets).toBeUndefined()
})

it('keeps a current AIC cache hit while the signal is still active', async () => {
  const controller = new AbortController()
  const { calls, options } = harness({
    code: 0,
    signal: null,
    stdout: JSON.stringify(GH_WITH_AIC),
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    signal: controller.signal,
    readUser: async () => cliCache('cli-user', CURRENT_AIC)
  })
  expect(controller.signal.aborted).toBe(false)
  expect(calls).toEqual([])
  expect(result.status).toBe('ok')
  expect(result.updatedAt).toBe(OBSERVED_AT)
  expect(result.usageMetadata?.copilotLogin).toBe('cli-user')
  expect(result.buckets?.map((bucket) => bucket.name)).toContain('AIC')
})

/** Fixed rejection for fetcher fallback tests. The spawn assertion stays outside the fetcher. */
function enoentRejection(): Promise<never> {
  return Promise.reject(Object.assign(new Error('spawn failed'), { code: 'ENOENT' }))
}

it('reports a missing gh binary as ENOENT outside the fetcher', async () => {
  const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
    const child = spawn('copilot-gh-missing-for-test', [], { windowsHide: true })
    child.once('error', resolve)
  })
  expect(error.code).toBe('ENOENT')
})

it('keeps a cache that is still current when gh spawn rejects, including the exact reset boundary', async () => {
  const resetAt = POLLED_AT + 60_000
  let clock = POLLED_AT
  const { options } = harness({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false
  })
  const current = await fetchCopilotRateLimits({
    ...options,
    now: () => clock,
    runCommand: async () => {
      clock = resetAt - 1
      return enoentRejection()
    },
    readUser: async () => chatCache(resetAt)
  })
  expect(current.status).toBe('ok')
  expect(current.updatedAt).toBe(OBSERVED_AT)
  expect(current.usageMetadata?.copilotLogin).toBe('cli-user')
  expect(current.buckets?.map((bucket) => bucket.name)).toEqual(['Chat'])

  clock = POLLED_AT
  const expired = await fetchCopilotRateLimits({
    ...options,
    now: () => clock,
    runCommand: async () => {
      clock = resetAt
      return enoentRejection()
    },
    readUser: async () => chatCache(resetAt)
  })
  expect(expired.status).toBe('error')
  expect(expired.error).toBe('Copilot usage request failed')
  expect(expired.updatedAt).toBe(resetAt)
  expect(expired.updatedAt).not.toBe(OBSERVED_AT)
  expect(expired.buckets).toBeUndefined()
  expect(expired.session).toBeNull()
  expect(expired.usageMetadata).toMatchObject({ failureKind: 'network', copilotLogin: 'cli-user' })
})

it('does not keep a cache when the refresh is cancelled, even if gh spawn rejects', async () => {
  const controller = new AbortController()
  const resetAt = POLLED_AT + 60_000
  const { options } = harness({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false
  })
  const result = await fetchCopilotRateLimits({
    ...options,
    signal: controller.signal,
    runCommand: async () => {
      controller.abort()
      return enoentRejection()
    },
    readUser: async () => chatCache(resetAt)
  })
  expect(result.status).toBe('error')
  expect(result.error).toBe('Copilot usage refresh was cancelled.')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.buckets).toBeUndefined()
  expect(result.usageMetadata).toMatchObject({
    failureKind: 'usage-unavailable',
    copilotLogin: 'cli-user'
  })

  const afterExit = new AbortController()
  const exited = await fetchCopilotRateLimits({
    ...options,
    signal: afterExit.signal,
    runCommand: async () => {
      afterExit.abort()
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'copilot request failed',
        timedOut: false
      }
    },
    readUser: async () => chatCache(resetAt)
  })
  expect(exited.status).toBe('error')
  expect(exited.error).toBe('Copilot usage refresh was cancelled.')
  expect(exited.buckets).toBeUndefined()
  expect(exited.updatedAt).not.toBe(OBSERVED_AT)
})
