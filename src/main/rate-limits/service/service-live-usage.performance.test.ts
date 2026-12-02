import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasMiniMaxSessionCookie } from '../../minimax/minimax-cookie-store'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { RateLimitService } from './rate-limit-service'

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: vi.fn(async () => false)
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const now = Date.parse('2026-06-02T12:00:00Z')
const reset = now / 1000 + 3600
const activeHome = resolve('fixture-selected')
const idleHome = resolve('fixture-unselected')

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each([100, 1000])(
  'keeps live usage attributable and bounded with %i saved accounts',
  async (size) => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    let enabled = true
    let credentialRevision = 1
    const request = vi.spyOn(globalThis, 'fetch')
    const service = new RateLimitService()
    service.setProviderUsagePolicyResolver(() => (enabled ? 'enabled' : 'disabled'))
    const accounts = Array.from({ length: size }, (_, index) => ({ id: String(index) }))
    const claudeRoster = vi.fn(() => accounts)
    const codexRoster = vi.fn(() => accounts.map((row) => ({ ...row, resolveHome: vi.fn() })))
    service.setInactiveClaudeAccountsResolver(claudeRoster)
    service.setInactiveCodexAccountsResolver(codexRoster)
    service.setLiveUsageAccountResolver((provider, home) =>
      home === activeHome || home === idleHome || (provider === 'claude' && home === null)
        ? {
            account: {
              accountId: home === activeHome ? 'selected' : home === null ? null : '0',
              runtime: 'host',
              wslDistro: null
            },
            credentialRevision,
            selectedOnHost: home === activeHome
          }
        : undefined
    )
    const published: RateLimitState[] = []
    service.onStateChange((snapshot) => published.push(snapshot))
    claudeRoster.mockClear()
    codexRoster.mockClear()
    vi.mocked(hasMiniMaxSessionCookie).mockClear()

    const claudeFrame = (home: string | null, percent: number, resetsAt = reset) => ({
      configDir: home,
      fiveHour: { used_percentage: percent, resets_at: resetsAt },
      sevenDay: null
    })
    const push = (home: string, percent: number, resetsAt = reset) => {
      service.ingestLiveClaudeRateLimits(claudeFrame(home, percent, resetsAt))
      service.ingestLiveCodexRateLimits(home, {
        rateLimits: { primary: { usedPercent: percent, windowDurationMins: 300, resetsAt } }
      })
    }
    push(activeHome, 17)
    await vi.advanceTimersByTimeAsync(0)
    push(idleHome, 71)
    await vi.advanceTimersByTimeAsync(0)

    expect(published).toHaveLength(2)
    const check = (reading: ProviderRateLimits | null | undefined, id: string, value: number) => {
      expect(reading).toMatchObject({
        session: { usedPercent: value },
        usageMetadata: { readingAccount: { accountId: id, runtime: 'host' } }
      })
    }
    check(published[1]?.claude, 'selected', 17)
    check(published[1]?.codex, 'selected', 17)
    check(published[1]?.inactiveClaudeAccounts[0]?.rateLimits, '0', 71)
    check(published[1]?.inactiveCodexAccounts[0]?.rateLimits, '0', 71)

    for (let i = 0; i < 20; i++) {
      push(idleHome, 71)
      push(idleHome, 50)
      push(idleHome, 99, reset - 3600)
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(published).toHaveLength(2)

    push(idleHome, 72)
    push(idleHome, 83)
    await vi.advanceTimersByTimeAsync(0)
    expect(published).toHaveLength(3)
    check(published[2]?.inactiveClaudeAccounts[0]?.rateLimits, '0', 83)
    check(published[2]?.inactiveCodexAccounts[0]?.rateLimits, '0', 83)

    enabled = false
    push(idleHome, 85)
    await vi.advanceTimersByTimeAsync(0)
    expect(published).toHaveLength(3)
    enabled = true

    const startedBeforeSignIn = service.bindLiveUsage(
      'claude',
      idleHome,
      (event: ReturnType<typeof claudeFrame>) => service.ingestLiveClaudeRateLimits(event)
    )
    credentialRevision += 1
    startedBeforeSignIn?.(claudeFrame(idleHome, 97))
    service.ingestLiveClaudeRateLimits(claudeFrame(null, 24))
    await vi.advanceTimersByTimeAsync(0)
    expect(published).toHaveLength(4)
    const latest = published[3]?.inactiveClaudeAccounts
    check(latest?.find((row) => row.accountId === '0')?.rateLimits, '0', 83)
    expect(
      latest?.find((row) => row.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)?.rateLimits
    ).toMatchObject({
      session: { usedPercent: 24 },
      usageMetadata: { readingAccount: { accountId: null } }
    })
    expect(claudeRoster).not.toHaveBeenCalled()
    expect(codexRoster).not.toHaveBeenCalled()
    expect(hasMiniMaxSessionCookie).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  }
)
