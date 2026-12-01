import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { expect, it, vi } from 'vitest'
import { readCopilotCliAccount, type CopilotCliUserRead } from './copilot-cli-user-cache'
import { fetchCopilotRateLimits, type FetchCopilotRateLimitsOptions } from './copilot-usage-fetcher'
import { COPILOT_UNCONFIRMED_TEXT } from '../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'

const configReads = vi.hoisted(() => {
  const paths: string[] = []
  return { paths }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      configReads.paths.push(String(args[0]))
      return actual.readFile(...args)
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      configReads.paths.push(String(args[0]))
      return actual.readFileSync(...args)
    }
  }
})

const OBSERVED_AT = 1_650_000_000_000
const POLLED_AT = 1_700_000_000_000

function cliCache(payload: unknown): CopilotCliUserRead {
  return { payload, configLogin: 'cli-user', retrievedAt: OBSERVED_AT, configRead: 'ok' }
}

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

function harness(): { options: FetchCopilotRateLimitsOptions; calls: ProcessSpec[] } {
  const calls: ProcessSpec[] = []
  const outcome: ProcessResult = {
    code: 0,
    signal: null,
    stdout: JSON.stringify(CURRENT_AIC),
    stderr: '',
    timedOut: false
  }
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
      now: () => POLLED_AT
    }
  }
}

it('does not open config.json or publish a cache or gh allowance on the real reader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copilot-chat-only-'))
  const home = join(root, 'home')
  const cache = join(root, 'cache')
  await mkdir(home)
  await mkdir(cache)
  await writeFile(
    join(home, 'config.json'),
    JSON.stringify({
      lastLoggedInUser: { login: 'cli-user' },
      fixtureMarker: 'fixture-marker'
    })
  )
  await writeFile(
    join(cache, 'copilot-user-cache.json'),
    JSON.stringify({
      copilotUserCache: {
        'cli-user': {
          retrievedAt: new Date(OBSERVED_AT).toISOString(),
          response: {
            login: 'cli-user',
            quota_snapshots: {
              chat: { entitlement: 100, remaining: 40, percent_remaining: 40, unlimited: false },
              premium_interactions: {
                entitlement: 6500,
                remaining: 440,
                percent_remaining: 6.7,
                unlimited: false
              }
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
  configReads.paths.length = 0
  try {
    const { calls, options } = harness()
    const result = await fetchCopilotRateLimits({ ...options, readUser: undefined })
    const account = await readCopilotCliAccount()
    const target = join(home, 'config.json')
    expect(configReads.paths.filter((path) => path === target)).toEqual([])
    expect(calls).toEqual([])
    expect(result.status).toBe('ok')
    expect(result.updatedAt).toBe(POLLED_AT)
    expect(result.session).toBeNull()
    expect(result.buckets).toBeUndefined()
    expect(result.error).toBeNull()
    expect(result.usageMetadata?.copilotUnconfirmed).toBe(true)
    expect(result.usageMetadata?.copilotLogin).toBeUndefined()
    expect(account).toEqual({
      signedIn: false,
      login: null,
      planType: null,
      error: null,
      configRead: 'unconfirmed'
    })
    expect(JSON.stringify({ result, account })).not.toContain('fixture-marker')
    expect(JSON.stringify(result)).not.toContain('AIC')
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

it('returns cancellation when the cache read aborts before a current AIC hit', async () => {
  const controller = new AbortController()
  const { calls, options } = harness()
  const result = await fetchCopilotRateLimits({
    ...options,
    signal: controller.signal,
    readUser: async () => {
      controller.abort()
      return cliCache(CURRENT_AIC)
    }
  })
  expect(calls).toEqual([])
  expect(result.status).toBe('error')
  expect(result.error).toBe('Copilot usage refresh was cancelled.')
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.buckets).toBeUndefined()
  expect(result.usageMetadata?.copilotLogin).toBeUndefined()
  expect(result.usageMetadata?.copilotUnconfirmed).toBe(true)
})

it('does not publish a current AIC cache hit while the signal is still active', async () => {
  const controller = new AbortController()
  const { calls, options } = harness()
  const result = await fetchCopilotRateLimits({
    ...options,
    signal: controller.signal,
    readUser: async () => cliCache(CURRENT_AIC)
  })
  expect(controller.signal.aborted).toBe(false)
  expect(calls).toEqual([])
  expect(result.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(result.usageMetadata?.copilotLogin).toBeUndefined()
  expect(result.buckets).toBeUndefined()
  expect(result.session).toBeNull()
  expect(result.updatedAt).toBe(POLLED_AT)
  expect(result.error).toBeNull()
})

it('reports a reader failure without attaching a login or allowance', async () => {
  const { calls, options } = harness()
  const result = await fetchCopilotRateLimits({
    ...options,
    readUser: async () => {
      throw new Error('fixture-marker')
    }
  })
  expect(calls).toEqual([])
  expect(result.status).toBe('error')
  expect(result.error).toBe('Copilot usage request failed')
  expect(result.buckets).toBeUndefined()
  expect(result.usageMetadata).toMatchObject({
    failureKind: 'network',
    copilotUnconfirmed: true
  })
  expect(result.usageMetadata?.copilotLogin).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain('fixture-marker')
})

it('reports a missing gh binary as ENOENT outside the fetcher', async () => {
  const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
    const child = spawn('copilot-gh-missing-for-test', [], { windowsHide: true })
    child.once('error', resolve)
  })
  expect(error.code).toBe('ENOENT')
})

it('uses the same unconfirmed sentence the settings row shows', () => {
  expect(COPILOT_UNCONFIRMED_TEXT).toBe('Copilot account and remaining AI credits are unconfirmed.')
})
