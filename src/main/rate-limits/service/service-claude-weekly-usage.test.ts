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

function weeklyMeter() {
  const resetsAt = START + 3_600_000
  const configDir = '/fixture/claude'
  const provenance = 'profile:fixture'
  vi.useFakeTimers()
  vi.setSystemTime(START)
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance
  }))
  const check = async (usedPercent: number) => {
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({
      provider: 'claude',
      session: null,
      weekly: { usedPercent, windowMinutes: 10080, resetsAt, resetDescription: null },
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: { authProvenance: provenance }
    })
    await service.refresh(['claude'])
  }
  const post = (sessionId: string, used_percentage: number, turnEndedAt?: number) =>
    service.ingestLiveClaudeRateLimits({
      turnEndedAt,
      sessionId,
      configDir,
      durationMs: 600_000,
      fiveHour: null,
      sevenDay: { used_percentage, resets_at: resetsAt }
    })

  onTestFinished(() => {
    service.stop()
    vi.useRealTimers()
  })
  const used = async () => (await service.getState()).claude?.weekly?.usedPercent
  return { service, post, check, used }
}

it('keeps a checked Claude credit across idle posts until a terminal observes new usage', async () => {
  const { service, post, check, used } = weeklyMeter()
  await check(20)
  vi.setSystemTime(START + 60_000)
  // First posts after restart establish each terminal's baseline.
  post('idle', 99)
  post('active', 97)
  expect(await used()).toBe(20)
  post('active', 100)
  expect(await used()).toBe(100)

  vi.setSystemTime(START + 120_000)
  await check(0)
  vi.setSystemTime(START + 180_000)
  post('active', 100)
  post('idle', 98, START + 90_000)
  expect((await service.getState()).claude).toMatchObject({
    weekly: { usedPercent: 0 },
    updatedAt: START + 120_000
  })
})

it('keeps a small live lead for five minutes from the change even across repeats', async () => {
  const { post, check, used } = weeklyMeter()
  await check(97)
  post('a', 97)
  post('a', 100)
  vi.setSystemTime(START + 30_000)
  await check(99)
  expect(await used()).toBe(100)
  vi.setSystemTime(START + 60_000)
  await check(100)
  vi.setSystemTime(START + 240_000)
  post('a', 100)
  vi.setSystemTime(START + 360_000)
  await check(99)
  expect(await used()).toBe(99)
})
