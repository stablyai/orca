import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AntigravityTargetUsageRead,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as usageFetcher from '../providers/antigravity/antigravity-usage-fetcher'
import {
  createDirectHost,
  SAVED_ACCOUNT,
  START,
  withPlatform
} from './service-antigravity-accounts.test-fixture'

const vaultStat = vi.hoisted(() => vi.fn(async (): Promise<void> => {}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    stat: (...args: Parameters<typeof fs.stat>) =>
      args[0] === '/test/vault' ? vaultStat() : fs.stat(...args)
  }
})
vi.mock('../providers/antigravity/antigravity-inactive-account-usage', () => ({
  sweepStaleInactiveAntigravityHomes: async () => {}
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const fetchAntigravityRateLimits = vi.fn<typeof usageFetcher.fetchAntigravityRateLimits>()
const directHost = createDirectHost(fetchAntigravityRateLimits)
const UBUNTU: RateLimitRuntimeTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  fetchAntigravityRateLimits.mockReset()
  vaultStat.mockReset()
  vi.spyOn(usageFetcher, 'fetchAntigravityRateLimits').mockImplementation(
    fetchAntigravityRateLimits
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

type Lane = 'host' | 'explicit WSL target' | 'passive join'
type Failure = 'vault EACCES' | 'login read timeout' | 'login read error'
// Which completions are inconclusive, and what the re-read returns.
type When = 'first' | 'second, hold' | 'second, quota'

const LANES: Lane[] = ['host', 'explicit WSL target', 'passive join']
const FAILURES: Failure[] = ['vault EACCES', 'login read timeout', 'login read error']
const WHENS: When[] = ['first', 'second, hold', 'second, quota']
const CASES = LANES.flatMap((lane) =>
  FAILURES.flatMap((failure) => WHENS.map((when) => [lane, failure, when] as const))
)

async function laneHost(lane: Lane) {
  const host = await directHost(lane === 'host' ? 'darwin' : 'win32')
  host.saved.push({ ...SAVED_ACCOUNT })
  return host
}

async function runLane(
  lane: Lane,
  rate: Awaited<ReturnType<typeof laneHost>>['rate']
): Promise<AntigravityTargetUsageRead | null> {
  if (lane === 'host') {
    await rate.refreshAntigravity()
    return null
  }
  if (lane === 'explicit WSL target') {
    return rate.readAntigravityUsageForTarget(UBUNTU, true)
  }
  const [, read] = await Promise.all([
    rate.refreshAntigravity(),
    rate.readAntigravityUsageForTarget(UBUNTU, false)
  ])
  return read
}

it.each(CASES)(
  '%s: %s at the %s completion spends at most one re-read',
  async (lane, failure, when) => {
    const { rate, controls, events } = await laneHost(lane)
    const run = async () => {
      if (lane !== 'host') {
        rate.setAntigravityFetchTarget(UBUNTU)
        await rate.syncAntigravityAccountsSnapshot()
        Object.assign(controls, { running: true, guestAgy: true })
      }
      const failing = when === 'first' ? 1 : 2
      let usages = 0
      let statPending = false
      let loginPending = false
      controls.onEvent = (event) => {
        if (event === 'usage') {
          usages += 1
          controls.signInRequired = usages > 1 && when !== 'second, quota'
          statPending = loginPending = true
        } else if (event === controls.email && loginPending) {
          loginPending = false
          if (failure !== 'vault EACCES' && usages <= failing) {
            throw new Error(
              failure === 'login read timeout' ? 'security timed out' : 'keychain error'
            )
          }
        }
      }
      vaultStat.mockImplementation(async () => {
        if (statPending) {
          statPending = false
          if (failure === 'vault EACCES' && usages <= failing) {
            throw Object.assign(new Error('denied'), { code: 'EACCES' })
          }
        }
      })
      const generation = rate.generation()
      const read = await runLane(lane, rate)
      const live = (await rate.getState()).antigravity
      expect(events.filter((event) => event === 'usage').length).toBeLessThanOrEqual(2)
      expect(rate.generation()).toBe(generation)
      expect(live?.weekly ?? null).toBeNull()
      if (when === 'second, quota') {
        expect(live?.status).toBe('fetching')
        if (read) {
          expect(read).toMatchObject({ reading: null, switched: true })
        }
        return
      }
      expect(live?.usageMetadata?.failureKind).toBe('missing-credentials')
      if (read) {
        expect(read.reading?.usageMetadata?.failureKind).toBe('missing-credentials')
      }
    }
    await (lane === 'host' ? run() : withPlatform('win32', run))
  }
)

it.each(LANES)(
  '%s: a confirmed switch moves the generation once and re-reads once',
  async (lane) => {
    const { rate, controls, events } = await laneHost(lane)
    const run = async () => {
      if (lane !== 'host') {
        rate.setAntigravityFetchTarget(UBUNTU)
        await rate.syncAntigravityAccountsSnapshot()
        Object.assign(controls, { running: true, guestAgy: true })
      }
      vaultStat.mockResolvedValue(undefined)
      controls.onEvent = (event) => {
        if (event === 'usage' && controls.email === 'alice@example.test') {
          controls.email = 'bob@example.test'
        }
      }
      const generation = rate.generation()
      const read = await runLane(lane, rate)
      expect(rate.generation()).toBe(generation + 1)
      expect(events.filter((event) => event === 'usage')).toHaveLength(2)
      const live = (await rate.getState()).antigravity
      expect(live?.usageMetadata?.account?.email).toBe('bob@example.test')
      if (read) {
        expect(read.reading?.usageMetadata?.account?.email).toBe('bob@example.test')
      }
    }
    await (lane === 'host' ? run() : withPlatform('win32', run))
  }
)
