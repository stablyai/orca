import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { getMainHttpClient, setMainHttpClient } from '../../network/http-client'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { RateLimitService } from './rate-limit-service'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({
  hasMiniMaxApiKey: async () => false
}))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({
  hasZcodePlanApiKey: async () => false
}))

const DAY_1 = Date.parse('2026-12-15T09:15:00Z')
const DAY_2 = Date.parse('2026-12-16T10:26:54Z')
const WEEKLY_RESET_MS = Date.parse('2026-12-20T00:00:00Z')
const WEEKLY_RESET_SEC = WEEKLY_RESET_MS / 1000
const TEST_CONFIG_DIR = '/claude/test-home'

function oauthWeekly(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: {
      usedPercent,
      windowMinutes: 10080,
      resetsAt: WEEKLY_RESET_MS,
      resetDescription: null
    },
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { authProvenance: 'profile:test' }
  }
}

function postStatusLine(
  service: RateLimitService,
  args: {
    paneKey: string
    sessionId: string
    weeklyPercent: number
    totalDurationMs: number
    apiDurationMs?: number
  }
): void {
  const form = readClaudeStatusLineForm({
    paneKey: args.paneKey,
    configDir: TEST_CONFIG_DIR,
    payload: JSON.stringify({
      session_id: args.sessionId,
      cost: {
        total_duration_ms: args.totalDurationMs,
        ...(args.apiDurationMs !== undefined ? { total_api_duration_ms: args.apiDurationMs } : {})
      },
      rate_limits: {
        seven_day: { used_percentage: args.weeklyPercent, resets_at: WEEKLY_RESET_SEC }
      }
    })
  })
  const event = form ? readClaudeStatusLineRateLimits(form) : null
  if (event) {
    service.ingestLiveClaudeRateLimits(event)
  }
}

function createClaudeOnlyService(): RateLimitService {
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir: TEST_CONFIG_DIR,
    envPatch: { CLAUDE_CONFIG_DIR: TEST_CONFIG_DIR },
    provenance: 'profile:test'
  }))
  return service
}

describe('Claude live statusline and OAuth usage reconciliation (#71444)', () => {
  let tempRoot: string | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DAY_1)
    vi.mocked(fetchActiveClaudeRateLimits).mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true })
      tempRoot = null
    }
  })

  it('trusts a fresh lower OAuth reading and fresh post-credit sessions over idle 99% statusline repeats while keeping upward live tracking', async () => {
    const service = createClaudeOnlyService()
    vi.mocked(fetchActiveClaudeRateLimits).mockImplementation(async () => oauthWeekly(98))
    await service.refresh(['claude'])

    // Two long-running terminal sessions reach 99% before an account-side weekly credit, then go idle.
    postStatusLine(service, {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      sessionId: 'idle-1',
      weeklyPercent: 99,
      totalDurationMs: 3_600_000,
      apiDurationMs: 12_000
    })
    postStatusLine(service, {
      paneKey: 'tab-2:22222222-2222-4222-8222-222222222222',
      sessionId: 'idle-2',
      weeklyPercent: 99,
      totalDurationMs: 1_800_000,
      apiDurationMs: 8_000
    })
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(99)
    const firstLiveUpdatedAt = (await service.getState()).claude?.updatedAt

    // Idle statusline ticks after the 30s dedupe window must not refresh updatedAt ("updated just now").
    vi.setSystemTime(DAY_1 + 45_000)
    postStatusLine(service, {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      sessionId: 'idle-1',
      weeklyPercent: 99,
      totalDurationMs: 3_645_000,
      apiDurationMs: 12_000
    })
    expect((await service.getState()).claude?.updatedAt).toBe(firstLiveUpdatedAt)

    // Within 5 minutes, an account-side weekly credit drops server usage to 85% with the same resetsAt.
    vi.setSystemTime(DAY_1 + 60_000)
    vi.mocked(fetchActiveClaudeRateLimits).mockImplementation(async () => oauthWeekly(85))
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(99)
    expect((await service.refresh(['claude'])).claude?.weekly?.usedPercent).toBe(85)

    // 2 seconds later, both idle sessions repaint their cached 99%; OAuth's 85% must hold.
    vi.setSystemTime(DAY_1 + 62_000)
    postStatusLine(service, {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      sessionId: 'idle-1',
      weeklyPercent: 99,
      totalDurationMs: 3_662_000,
      apiDurationMs: 12_000
    })
    postStatusLine(service, {
      paneKey: 'tab-2:22222222-2222-4222-8222-222222222222',
      sessionId: 'idle-2',
      weeklyPercent: 99,
      totalDurationMs: 1_862_000,
      apiDurationMs: 8_000
    })
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(85)

    // An older pre-credit session that was sitting at 40% must still not roll 85% backward.
    postStatusLine(service, {
      paneKey: 'tab-0:00000000-0000-4000-8000-000000000000',
      sessionId: 'older-idle',
      weeklyPercent: 40,
      totalDurationMs: 7_200_000,
      apiDurationMs: 5_000
    })
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(85)

    // Legitimate in-turn upward progress during an in-flight OAuth poll still wins over the older poll sample.
    const inFlightOAuth = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchActiveClaudeRateLimits).mockReturnValueOnce(inFlightOAuth.promise)
    vi.setSystemTime(DAY_1 + 90_000)
    const pendingRefresh = service.refresh(['claude'])
    await vi.waitFor(() => expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(3))
    postStatusLine(service, {
      paneKey: 'tab-3:33333333-3333-4333-8333-333333333333',
      sessionId: 'active-3',
      weeklyPercent: 86,
      totalDurationMs: 10_000,
      apiDurationMs: 2_500
    })
    // Idle 99% ticks during the same in-flight fetch still lose.
    postStatusLine(service, {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      sessionId: 'idle-1',
      weeklyPercent: 99,
      totalDurationMs: 3_690_000,
      apiDurationMs: 12_000
    })
    inFlightOAuth.resolve(oauthWeekly(85))
    expect((await pendingRefresh).claude?.weekly?.usedPercent).toBe(86)

    // If another server-side credit drops usage to 84% before OAuth polls, a fresh session started after 86% updates it.
    vi.setSystemTime(DAY_1 + 180_000)
    postStatusLine(service, {
      paneKey: 'tab-4:44444444-4444-4444-8444-444444444444',
      sessionId: 'fresh-4',
      weeklyPercent: 84,
      totalDurationMs: 5_000,
      apiDurationMs: 1_500
    })
    // Wait: 86 -> 84 is a 2-point drop (> 1% rounding tolerance) from a session born at DAY_1 + 175_000 > DAY_1 + 90_000!
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(84)
    postStatusLine(service, {
      paneKey: 'tab-2:22222222-2222-4222-8222-222222222222',
      sessionId: 'idle-2',
      weeklyPercent: 99,
      totalDurationMs: 1_980_000,
      apiDurationMs: 8_000
    })
    expect((await service.getState()).claude?.weekly?.usedPercent).toBe(84)
  })

  it('ignores 99% statusline posts from yesterday’s idle panes reconnecting 2s after an Orca restart OAuth fetch of 85%', async () => {
    vi.useRealTimers()
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-71444-'))
    const userDataPath = join(tempRoot, 'orca-user-data')
    const pane1 = 'tab-1:11111111-1111-4111-8111-111111111111'
    const pane2 = 'tab-2:22222222-2222-4222-8222-222222222222'
    const sess1 = '11111111-1111-4111-8111-aaaaaaaaaaaa'
    const sess2 = '22222222-2222-4222-8222-bbbbbbbbbbbb'

    vi.useFakeTimers({ toFake: ['Date'], now: DAY_1 })
    const serverBeforeRestart = new AgentHookServer()
    await serverBeforeRestart.start({ env: 'production', userDataPath })
    try {
      const env1 = serverBeforeRestart.buildPtyEnv()
      for (const [paneKey, sessionId] of [
        [pane1, sess1],
        [pane2, sess2]
      ] as const) {
        for (const payload of [
          { hook_event_name: 'SessionStart', source: 'startup' },
          { hook_event_name: 'UserPromptSubmit', prompt: 'work' },
          { hook_event_name: 'Stop', last_assistant_message: 'Done.' }
        ]) {
          const res = await fetch(`http://127.0.0.1:${env1.ORCA_AGENT_HOOK_PORT}/hook/claude`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Connection: 'close',
              'X-Orca-Agent-Hook-Token': env1.ORCA_AGENT_HOOK_TOKEN
            },
            body: new URLSearchParams({
              paneKey,
              env: 'production',
              payload: JSON.stringify({ session_id: sessionId, ...payload })
            })
          })
          expect(res.status).toBe(204)
        }
      }
    } finally {
      serverBeforeRestart.stop()
    }

    // Next day: Orca restarts, fetches OAuth 85% at 10:26:54, and 2s later the idle panes reconnect with cached 99%.
    vi.setSystemTime(DAY_2)
    const serverAfterRestart = new AgentHookServer()
    await serverAfterRestart.start({ env: 'production', userDataPath })
    const service = createClaudeOnlyService()
    serverAfterRestart.setClaudeStatusLineListener((event) => {
      service.ingestLiveClaudeRateLimits(event)
    })
    try {
      vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce(oauthWeekly(85))
      expect((await service.refresh(['claude'])).claude?.weekly?.usedPercent).toBe(85)

      vi.setSystemTime(DAY_2 + 2_000)
      const env2 = serverAfterRestart.buildPtyEnv()
      for (const [paneKey, sessionId] of [
        [pane1, sess1],
        [pane2, sess2]
      ] as const) {
        const res = await fetch(
          `http://127.0.0.1:${env2.ORCA_AGENT_HOOK_PORT}${CLAUDE_STATUSLINE_PATHNAME}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Connection: 'close',
              'X-Orca-Agent-Hook-Token': env2.ORCA_AGENT_HOOK_TOKEN
            },
            body: new URLSearchParams({
              paneKey,
              configDir: TEST_CONFIG_DIR,
              env: 'production',
              payload: JSON.stringify({
                session_id: sessionId,
                cost: { total_duration_ms: DAY_2 + 2_000 - DAY_1, total_api_duration_ms: 15_000 },
                rate_limits: {
                  seven_day: { used_percentage: 99, resets_at: WEEKLY_RESET_SEC }
                }
              })
            })
          }
        )
        expect(res.status).toBe(204)
      }

      expect((await service.getState()).claude?.weekly?.usedPercent).toBe(85)
    } finally {
      serverAfterRestart.stop()
      service.stop()
    }
  })

  it.each([true, false])(
    'keeps in-flight changes per window (pre-dispatch post: %s)',
    async (preparing) => {
      const service = createClaudeOnlyService()
      const window = (used_percentage: number) => ({ used_percentage, resets_at: WEEKLY_RESET_SEC })
      const post = (
        id: string,
        fiveHour: number | null,
        sevenDay: number | null,
        activity: number
      ) =>
        service.ingestLiveClaudeRateLimits({
          sessionId: id,
          configDir: TEST_CONFIG_DIR,
          lastActivityAt: DAY_1 + activity,
          fiveHour: fiveHour === null ? null : window(fiveHour),
          sevenDay: sevenDay === null ? null : window(sevenDay)
        })
      vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce(oauthWeekly(40))
      await service.refresh(['claude'])
      const saved = getMainHttpClient()
      setMainHttpClient({
        proxySession: () => null,
        fetch: async (_url, init) => {
          // The first post happens during preparation, the second while HTTP is in flight.
          vi.setSystemTime(DAY_1 + 1000)
          if (preparing) {
            post('preparation', null, 99, 1000)
          }
          vi.setSystemTime(DAY_1 + 2000)
          init?.beforeSend?.()
          vi.setSystemTime(DAY_1 + 3000)
          post('live', 50, null, 3000)
          vi.setSystemTime(DAY_1 + 5000)
          return Response.json({ five_hour: window(20), seven_day: window(60) })
        }
      })
      try {
        let sample: Promise<ProviderRateLimits> | undefined
        vi.mocked(fetchActiveClaudeRateLimits).mockImplementation(
          () => (sample ??= fetchClaudeOAuthUsage('fixture'))
        )
        const merged = (await service.refresh(['claude'])).claude
        expect([merged?.session?.usedPercent, merged?.weekly?.usedPercent]).toEqual([50, 60])
        post('idle', 52, 98, 4000)
        const next = (await service.getState()).claude
        expect([next?.session?.usedPercent, next?.weekly?.usedPercent]).toEqual([52, 60])
        // A shared OAuth sample retains its original dispatch time when read again.
        vi.setSystemTime(DAY_1 + 7000)
        const reused = (await service.refresh(['claude'])).claude
        expect([reused?.session?.usedPercent, reused?.weekly?.usedPercent]).toEqual([52, 60])
        service.setClaudeOAuthUsageEnabledResolver(() => false)
        service.discardClaudeOAuthUsage()
        const cached = (await service.getState()).claude
        expect([cached?.session?.usedPercent, cached?.weekly]).toEqual([52, null])
      } finally {
        setMainHttpClient(saved)
      }
    }
  )

  it('allows an earlier terminal report to fill a missing window without replacing the newer one', async () => {
    const service = createClaudeOnlyService()
    service.setClaudeOAuthUsageEnabledResolver(() => false)
    await service.refresh(['claude'])
    vi.setSystemTime(DAY_1 + 5000)
    const window = (used_percentage: number) => ({ used_percentage, resets_at: WEEKLY_RESET_SEC })
    service.ingestLiveClaudeRateLimits({
      configDir: TEST_CONFIG_DIR,
      sessionId: 'recent',
      fiveHour: window(40),
      sevenDay: null
    })
    service.ingestLiveClaudeRateLimits({
      configDir: TEST_CONFIG_DIR,
      sessionId: 'older',
      lastActivityAt: DAY_1 + 3000,
      fiveHour: window(98),
      sevenDay: window(60)
    })
    const result = (await service.getState()).claude
    expect([result?.session?.usedPercent, result?.weekly?.usedPercent, result?.updatedAt]).toEqual([
      40,
      60,
      DAY_1 + 5000
    ])
  })
})
