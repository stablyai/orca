// @orca-isolated-worker The WSL catalog retains unregistrations for the process lifetime.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnregisteredWslDistro } from '../../wsl/discovery/distro-catalog'
import { resolveWslDefaultDistro } from '../../wsl/discovery/wsl-default-distro'
import * as registry from '../../wsl/discovery/wsl-distro-registry-id'
import * as usage from '../providers/claude/claude-active-usage-fetch'
import { RateLimitService } from './rate-limit-service'

const target = { runtime: 'wsl' } as const
const registrations = ['Ubuntu', 'Debian'].map((distro) => ({
  id: distro,
  distro,
  version: 2 as const
}))
let limits: RateLimitService
let defaultId: string

function postDebian(): void {
  limits.ingestLiveClaudeRateLimits(
    { configDir: null, fiveHour: { used_percentage: 32 }, sevenDay: null },
    { ...target, wslDistro: 'debian' }
  )
}

beforeEach(async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.useFakeTimers({ toFake: ['performance'] })
  defaultId = 'Ubuntu'
  vi.spyOn(registry, 'readLxssRegistry').mockImplementation(async () => ({
    registrations,
    defaultId
  }))
  await resolveWslDefaultDistro({ refresh: true })
  limits = new RateLimitService()
  limits.setClaudeFetchTarget(target)
  limits.setClaudeAuthPreparationResolver(
    async () => {
      const wslDistro = await resolveWslDefaultDistro()
      if (typeof wslDistro !== 'string') {
        return {
          configDir: '',
          envPatch: {},
          provenance: 'profile:unavailable',
          usageError: 'No default'
        }
      }
      return {
        configDir: '',
        envPatch: {},
        provenance: wslDistro,
        readingAccount: { ...target, wslDistro, accountId: null }
      }
    },
    () => null
  )
  limits.start({ fetchImmediately: false })
})

afterEach(() => {
  limits.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('keeps the first report from a new default when a refresh joins its registry read', async () => {
  limits.setClaudeOAuthUsageEnabledResolver(() => false)
  const pending = Promise.withResolvers<registry.LxssRegistry>()
  vi.mocked(registry.readLxssRegistry).mockReturnValueOnce(pending.promise)
  defaultId = 'Debian'
  postDebian()
  const refresh = limits.refreshClaudeForTarget(target, true)
  pending.resolve({ registrations, defaultId })
  const state = await refresh
  expect(state.claude).toMatchObject({
    session: { usedPercent: 32 },
    usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
  })
})

it('settles the original refresh on the new default when it changes during OAuth', async () => {
  vi.spyOn(usage, 'fetchActiveClaudeRateLimits').mockImplementation(async (options) => {
    const readingAccount = options?.authPreparation?.readingAccount
    const usedPercent = readingAccount?.wslDistro === 'Debian' ? 12 : 87
    defaultId = 'Debian'
    vi.advanceTimersByTime(5100)
    return {
      provider: 'claude',
      status: 'ok',
      session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: Date.now(),
      error: null,
      usageMetadata: { readingAccount }
    }
  })
  const state = await limits.refreshClaudeForTarget(target, true)
  expect(state.claude).toMatchObject({
    session: { usedPercent: 12 },
    usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
  })
})

it.each([
  ['warm', 'older read'],
  ['cold', 'older read'],
  ['cold', 'catalog change'],
  ['warm', 'catalog change']
])('keeps a report across a stale %s default lookup (%s)', async (cache, cause) => {
  if (cache === 'cold') {
    vi.mocked(registry.readLxssRegistry).mockResolvedValueOnce({
      registrations: [],
      defaultId: null
    })
    await resolveWslDefaultDistro({ refresh: true })
  }
  const pending = Promise.withResolvers<registry.LxssRegistry>()
  vi.mocked(registry.readLxssRegistry).mockReturnValueOnce(pending.promise)
  if (cause === 'older read') {
    void resolveWslDefaultDistro({ refresh: true })
  }
  defaultId = 'Debian'
  postDebian()
  if (cause === 'catalog change') {
    forgetUnregisteredWslDistro(`Fedora-${cache}`)
  }
  pending.resolve({ registrations, defaultId: cause === 'older read' ? 'Ubuntu' : defaultId })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(limits.usageReading('claude')).toMatchObject({
    session: { usedPercent: 32 },
    usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
  })
})

it('does not publish a pending report after provider usage is disabled', async () => {
  const pending = Promise.withResolvers<registry.LxssRegistry>()
  vi.mocked(registry.readLxssRegistry).mockReturnValueOnce(pending.promise)
  defaultId = 'Debian'
  postDebian()
  limits.setProviderUsagePolicyResolver(() => 'disabled')
  pending.resolve({ registrations, defaultId })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect((await limits.getState()).claude).toMatchObject({ status: 'unavailable', session: null })
})

it('resolves the first full refresh when discovery succeeds during settlement', async () => {
  limits.setClaudeFetchTarget({ runtime: 'host' })
  vi.mocked(registry.readLxssRegistry).mockResolvedValueOnce({ registrations: [], defaultId: null })
  await resolveWslDefaultDistro({ refresh: true })
  limits.setClaudeFetchTarget(target)
  limits.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  vi.spyOn(usage, 'fetchActiveClaudeRateLimits').mockImplementation(async (options) => {
    const readingAccount = options?.authPreparation?.readingAccount
    defaultId = 'Debian'
    vi.advanceTimersByTime(5100)
    return {
      provider: 'claude',
      status: readingAccount ? 'ok' : 'error',
      session: readingAccount
        ? { usedPercent: 73, windowMinutes: 300, resetsAt: null, resetDescription: null }
        : null,
      weekly: null,
      updatedAt: Date.now(),
      error: options?.authPreparation?.usageError ?? null,
      usageMetadata: { readingAccount }
    }
  })
  expect((await limits.refresh()).claude).toMatchObject({
    status: 'ok',
    session: { usedPercent: 73 },
    usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
  })
})

it('honors Retry-After when switching back to the attempted account', async () => {
  vi.spyOn(usage, 'fetchActiveClaudeRateLimits').mockImplementation(async (options) => {
    const attemptedAccount = options?.authPreparation?.readingAccount
    defaultId = 'Debian'
    vi.advanceTimersByTime(5100)
    return {
      provider: 'claude',
      status: 'error',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: '429',
      usageMetadata: {
        attemptedAccount,
        retryAtMs: Date.now() + 3_600_000,
        failureKind: 'rate-limited'
      }
    }
  })
  await limits.refreshClaudeForTarget(target, true)
  defaultId = 'Ubuntu'
  await resolveWslDefaultDistro({ refresh: true })
  expect(limits.requestUsageReading('claude')).toBe(false)
})
