import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountCooldown } from '../../../shared/settings/account-cooldown-record'
import { nextAutomaticAccountSwitchState } from '../../../shared/settings/host-owned-settings'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { resolveNextHostAccount, selectNextHostAccount } from './next-account-resolution'
import {
  HOUR,
  NOW,
  sessionReading,
  withClaudeAccounts
} from './next-account-resolution-test-fixture'

const FABLE = 'claude-fable-5'
const OPUS = 'claude-opus-5'
const MINUTE = 60_000

function fableReading(accountId: string, fableUsed: number, updatedAt: number): ProviderRateLimits {
  return {
    ...sessionReading(accountId, 30, 2, updatedAt),
    fableWeekly: {
      usedPercent: fableUsed,
      resetsAt: NOW + 4 * 24 * HOUR,
      windowMinutes: 10080,
      resetDescription: null
    }
  }
}

const observe = (...readings: ProviderRateLimits[]) =>
  indexAccountUsageObservations(
    null,
    readings.map((r) => ({ accountId: r.usageMetadata!.readingAccount!.accountId!, rateLimits: r }))
  )

const fableWall: AccountCooldown = {
  until: NOW + 5 * HOUR,
  at: NOW - 10 * MINUTE,
  window: 'fableWeekly'
}

it('a Fable wall leaves the login eligible for an Opus conversation, not a Fable one', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c'],
    ['a', 'b', 'c'],
    async ({ homeOf, transcriptPath, settings }) => {
      const pick = (
        model: string,
        cooldowns: Record<string, AccountCooldown>,
        modelFallback = false
      ) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns,
          modelFallback,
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
          now: NOW
        })
      await expect(pick(OPUS, { b: fableWall })).resolves.toMatchObject({ id: 'b' })
      await expect(pick(FABLE, { b: fableWall })).resolves.toMatchObject({ id: 'c' })
      // A shared wall and the older bare-number form still hold every conversation.
      const sharedWall: AccountCooldown = { until: NOW + 5 * HOUR, at: NOW - 10 * MINUTE }
      await expect(pick(OPUS, { b: sharedWall })).resolves.toMatchObject({ id: 'c' })
      await expect(pick(OPUS, { b: NOW + 5 * HOUR })).resolves.toMatchObject({ id: 'c' })
      // With no login left for Fable, the walled one still serves the chat's fallback model.
      await expect(pick(FABLE, { b: fableWall, c: sharedWall }, true)).resolves.toEqual(
        expect.objectContaining({ id: 'b', modelFallback: true })
      )
      await expect(pick(FABLE, { b: fableWall, c: sharedWall })).resolves.toBeUndefined()
      await expect(pick(FABLE, { b: sharedWall, c: NOW + 5 * HOUR }, true)).resolves.toBeUndefined()
    }
  )
})

it('a fresh reading with room taken after the cut ends the cooldown; a stale or earlier one does not', async () => {
  await withClaudeAccounts(['a', 'b'], ['a', 'b'], async ({ homeOf, transcriptPath, settings }) => {
    const pick = (cooldown: AccountCooldown, reading: ProviderRateLimits, now = NOW) =>
      selectNextHostAccount({
        provider: 'claude',
        settings,
        observations: observe(reading),
        cooldowns: { b: cooldown },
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
        now
      })
    // Fresh, after the cut, Fable room: the cooldown ends.
    await expect(pick(fableWall, fableReading('b', 40, NOW - MINUTE))).resolves.toMatchObject({
      id: 'b'
    })
    // Fresh and after the cut, but the window is still spent: it holds.
    await expect(pick(fableWall, fableReading('b', 100, NOW - MINUTE))).resolves.toBeUndefined()
    // Fresh and after the cut, but without the walled window: it holds.
    await expect(pick(fableWall, sessionReading('b', 30, 2, NOW - MINUTE))).resolves.toBeUndefined()
    // Room, but read before the cut: it holds.
    await expect(pick(fableWall, fableReading('b', 40, NOW - 20 * MINUTE))).resolves.toBeUndefined()
    // Room, read after the cut, but stale by now: it holds.
    const longAgo: AccountCooldown = {
      until: NOW + 5 * HOUR,
      at: NOW - 3 * HOUR,
      window: 'fableWeekly'
    }
    await expect(pick(longAgo, fableReading('b', 40, NOW - 2 * HOUR))).resolves.toBeUndefined()
    // The bare-number form never ends early.
    await expect(pick(NOW + 5 * HOUR, fableReading('b', 40, NOW - MINUTE))).resolves.toBeUndefined()
  })
})

it('names the walled model window when only it is spent, and records it on the cooldown', async () => {
  await withClaudeAccounts(['a', 'b'], ['a', 'b'], async ({ homeOf, transcriptPath, settings }) => {
    const resolve = (activeReading: ProviderRateLimits) =>
      resolveNextHostAccount({
        provider: 'claude',
        settings,
        observations: observe(activeReading),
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
    await expect(resolve(fableReading('a', 100, NOW - MINUTE))).resolves.toMatchObject({
      candidate: { id: 'b' },
      cutWindow: 'fableWeekly'
    })
    const sharedSpent = {
      ...fableReading('a', 100, NOW - MINUTE),
      session: sessionReading('a', 100, 2).session
    }
    const shared = await resolve(sharedSpent)
    expect(shared).toMatchObject({ candidate: { id: 'b' } })
    expect(shared).not.toHaveProperty('cutWindow')
  })

  const saved = nextAutomaticAccountSwitchState(
    {},
    'claude',
    'a',
    NOW + 5 * HOUR,
    ['cut'],
    NOW,
    undefined,
    {
      at: NOW - MINUTE,
      window: 'fableWeekly'
    }
  )
  expect(saved.accountCooldowns?.claude?.a).toEqual({
    until: NOW + 5 * HOUR,
    at: NOW - MINUTE,
    window: 'fableWeekly'
  })
  // A later shared wall widens it; a Fable wall never narrows a shared one.
  const widened = nextAutomaticAccountSwitchState(
    saved,
    'claude',
    'a',
    NOW + 6 * HOUR,
    [],
    NOW,
    undefined,
    {
      at: NOW
    }
  )
  expect(widened.accountCooldowns?.claude?.a).toEqual({ until: NOW + 6 * HOUR, at: NOW })
  const kept = nextAutomaticAccountSwitchState(
    widened,
    'claude',
    'a',
    NOW + HOUR,
    [],
    NOW,
    undefined,
    {
      at: NOW,
      window: 'fableWeekly'
    }
  )
  expect(kept.accountCooldowns?.claude?.a).toEqual({ until: NOW + 6 * HOUR, at: NOW })
})
