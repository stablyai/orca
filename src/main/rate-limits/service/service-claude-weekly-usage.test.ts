import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../../shell-environment/login-shell-environment', async (original) => ({
  ...(await original<object>()),
  resolveLoginShellEnvironment: async () => ({})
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

it.each([
  ['the computer’s own login', 'system', 'Claude Code-credentials/claude-code-user'],
  ['an account that needs a new sign-in', 'profile:unavailable', undefined]
])(
  'reads usage again when %s changes in Windows Credential Manager',
  async (_, provenance, own) => {
    const home = await mkdtemp(join(tmpdir(), 'orca-claude-watch-'))
    const configDir = join(home, '.claude')
    await mkdir(configDir)
    const state = JSON.stringify({ cachedGrowthBookFeatures: { tengu_windows_credman: true } })
    await writeFile(join(own ? home : configDir, '.claude.json'), state)
    const suffix = createHash('sha256').update(configDir).digest('hex').slice(0, 8)
    const target = own ?? `Claude Code-credentials-${suffix}/claude-code-user`
    let entry = '{"claudeAiOauth":{"accessToken":"old"}}'
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    setWindowsSecurityForTests({
      ...createFakeWindowsSecurity(),
      readGenericCredentialAsync: async (name) => (name === target ? Buffer.from(entry) : null)
    })
    const service = new RateLimitService()
    onTestFinished(async () => {
      service.stop()
      vi.useRealTimers()
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      resetWindowsSecurityLoadForTests()
      await rm(home, { recursive: true, force: true })
    })
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'claude' ? 'enabled' : 'disabled'
    )
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir,
      envPatch: {},
      provenance,
      ...(own ? {} : { usageError: 'Sign in again.' })
    }))
    const fetched = vi.mocked(fetchActiveClaudeRateLimits)
    fetched.mockReset().mockImplementation(async () => ({
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: START,
      error: 'Claude usage updates the next time Claude runs.',
      status: 'error',
      usageMetadata: { failureKind: 'stale-token', authProvenance: provenance }
    }))
    await service.refresh(['claude'])
    await service.refreshIfStale()
    expect(fetched).toHaveBeenCalledTimes(1)
    entry = '{"claudeAiOauth":{"accessToken":"new"}}'
    await service.refreshIfStale()
    expect(fetched).toHaveBeenCalledTimes(2)
  }
)
