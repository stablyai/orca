import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
        throw new Error('Expected a registered default')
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
  limits.ingestLiveClaudeRateLimits(
    { configDir: null, fiveHour: { used_percentage: 32 }, sevenDay: null },
    { ...target, wslDistro: 'debian' }
  )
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
