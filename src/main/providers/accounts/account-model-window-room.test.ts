import { expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { readingAtCap } from './account-cooldown-hold'
import { selectNextHostAccount } from './next-account-resolution'
import {
  HOUR,
  NOW,
  sessionReading,
  withClaudeAccounts
} from './next-account-resolution-test-fixture'

const FABLE = 'claude-fable-5'

function fableReading(accountId: string, fableUsed: number, updatedAt = NOW): ProviderRateLimits {
  return {
    ...sessionReading(accountId, 40, 2, updatedAt),
    fableWeekly: {
      usedPercent: fableUsed,
      resetsAt: NOW + 5 * HOUR,
      windowMinutes: 10080,
      resetDescription: null
    }
  }
}

it('reads a live login before a chat with its own model window moves to it', async () => {
  await withClaudeAccounts(['a', 'b', 'c'], ['a', 'b', 'c'], async (fixture) => {
    const { homeOf, transcriptPath, settings } = fixture
    const verifyAccount = vi.fn(async (id: string) => ({
      kind: 'ok' as const,
      reading: fableReading(id, id === 'b' ? 100 : 10)
    }))
    const pick = (model: string) =>
      selectNextHostAccount({
        provider: 'claude',
        settings,
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'cut-chat',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('a') },
              options: { model }
            }),
            transcriptPath
          }
        ],
        now: NOW,
        verifyAccount,
        // Another chat runs on b: its sign-in is proven, its Fable window is not.
        liveAccountHomes: [homeOf('b')]
      })

    await expect(pick(FABLE)).resolves.toMatchObject({ id: 'c' })
    expect(verifyAccount.mock.calls.map(([id]) => id)).toEqual(['b', 'c'])

    verifyAccount.mockClear()
    await expect(pick('claude-sonnet')).resolves.toMatchObject({ id: 'b' })
    expect(verifyAccount).not.toHaveBeenCalled()
  })
})

it('counts a model window the meter shows as full as spent', async () => {
  await withClaudeAccounts(['a', 'b', 'c'], ['a', 'b', 'c'], async (fixture) => {
    const { homeOf, transcriptPath, settings } = fixture
    const observations = indexAccountUsageObservations(null, [
      { accountId: 'b', rateLimits: fableReading('b', 99.6) },
      { accountId: 'c', rateLimits: fableReading('c', 99.4) }
    ])
    await expect(
      selectNextHostAccount({
        provider: 'claude',
        settings,
        observations,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'cut-chat',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('a') },
              options: { model: FABLE }
            }),
            transcriptPath
          }
        ],
        now: NOW
      })
    ).resolves.toMatchObject({ id: 'c' })
  })
})

it("names the cap a fresh reading shows for the session's own model, and nothing else", () => {
  const full = fableReading('a', 100)
  expect(readingAtCap(full, 'fableWeekly', NOW)).toEqual({ resetsAt: NOW + 5 * HOUR })
  // Another model's session still has the shared windows' room.
  expect(readingAtCap(full, undefined, NOW)).toBeNull()
  expect(readingAtCap(fableReading('a', 80), 'fableWeekly', NOW)).toBeNull()
  expect(readingAtCap(fableReading('a', 100, NOW - 10 * HOUR), 'fableWeekly', NOW)).toBeNull()
  expect(readingAtCap(null, 'fableWeekly', NOW)).toBeNull()
  // Paid overage still carries the turns: nothing is refused, so nothing moves.
  const overage: ProviderRateLimits = {
    ...full,
    extraUsage: {
      enabled: true,
      disabledReason: null,
      resetsAt: null,
      unit: 'credits',
      balance: 0,
      unlimited: true
    }
  }
  expect(readingAtCap(overage, 'fableWeekly', NOW)).toBeNull()
})
