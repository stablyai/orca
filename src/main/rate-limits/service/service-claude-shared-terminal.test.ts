import { expect, it, vi } from 'vitest'
import { paneKeyPtyId } from '../../pty/pane/key-state'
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

it('keeps separate usage histories for two Claude sessions in one terminal', async () => {
  const start = 1_700_000_000_000
  const resetsAt = start + 3_600_000
  const paneKey = 'tab-1:leaf-a'
  const configDir = '/fixture/claude'
  const provenance = 'profile:fixture'
  vi.useFakeTimers()
  vi.setSystemTime(start)
  paneKeyPtyId.set(paneKey, '1')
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
  const report = (sessionId: string, used_percentage: number) =>
    service.ingestLiveClaudeRateLimits({
      paneKey,
      sessionId,
      configDir,
      durationMs: 600_000,
      fiveHour: null,
      sevenDay: { used_percentage, resets_at: resetsAt }
    })

  try {
    await check(60)
    vi.setSystemTime(start + 60_000)
    report('first', 60)
    report('second', 60)
    report('first', 70)
    report('second', 75)
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(75)

    report('first', 100)
    report('second', 75)
    vi.setSystemTime(start + 120_000)
    await check(20)
    vi.setSystemTime(start + 180_000)
    report('second', 21)
    report('first', 100)
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(21)
  } finally {
    service.stop()
    paneKeyPtyId.delete(paneKey)
    vi.useRealTimers()
  }
})
