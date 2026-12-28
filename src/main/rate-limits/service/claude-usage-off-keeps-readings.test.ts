import { expect, it, onTestFinished, vi } from 'vitest'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const START = 1_700_000_000_000
const configDir = '/fixture/claude'
const provenance = 'profile:fixture'

function checkedReading(usedPercent: number) {
  return {
    provider: 'claude' as const,
    session: null,
    weekly: {
      usedPercent,
      windowMinutes: 10080,
      resetsAt: START + 3_600_000,
      resetDescription: null
    },
    updatedAt: Date.now(),
    error: null,
    status: 'ok' as const,
    usageMetadata: { authProvenance: provenance }
  }
}

function harness(oauth: { value: boolean }) {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  service.setClaudeOAuthUsageEnabledResolver(() => oauth.value)
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance
  }))
  onTestFinished(() => {
    service.stop()
    vi.useRealTimers()
  })
  return service
}

it('keeps the checked reading when the usage check is turned off, including on later cycles', async () => {
  const oauth = { value: true }
  const service = harness(oauth)
  vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce(checkedReading(20))
  await service.refresh(['claude'])
  expect((await service.getState()).claude?.weekly?.usedPercent).toBe(20)

  oauth.value = false
  service.discardClaudeOAuthUsage()
  expect((await service.getState()).claude?.weekly?.usedPercent).toBe(20)

  vi.setSystemTime(START + 60_000)
  await service.refresh(['claude'])
  expect((await service.getState()).claude?.weekly?.usedPercent).toBe(20)
})

it('keeps a live session reading when the usage check is turned off', async () => {
  const oauth = { value: true }
  const service = harness(oauth)
  vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce(checkedReading(20))
  await service.refresh(['claude'])
  service.ingestLiveClaudeRateLimits({
    sessionId: 'fixture-session',
    configDir,
    durationMs: 600_000,
    fiveHour: { used_percentage: 12, resets_at: START + 1_800_000 },
    sevenDay: null
  })
  expect((await service.getState()).claude?.session?.usedPercent).toBe(12)

  oauth.value = false
  service.discardClaudeOAuthUsage()
  expect((await service.getState()).claude?.session?.usedPercent).toBe(12)
})
