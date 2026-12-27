import { expect, it } from 'vitest'
import { usageLimitFromBlockers } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  accountHoldVerdict,
  recordQuotaDemand
} from './structured-agent-session-usage-limit-account-verdict'
import { record, SESSION } from './testing/structured-agent-session-restart-resume.test-fixture'

it.each(['claude', 'codex'] as const)(
  'only releases a deadline-only %s stop on fresh room after redemption',
  (provider) => {
    const now = 1_800_000_000_000
    const resetsAt = now + 3_600_000
    const turnEndedAt = now - 120_000
    const redeemedAt = now - 60_000
    const updatedAt = now - 30_000
    const session = { usedPercent: 0, windowMinutes: 300, resetsAt, resetDescription: null }
    const weekly = { ...session, usedPercent: 70, windowMinutes: 10080 }
    const reading: ProviderRateLimits = {
      provider,
      session,
      weekly,
      updatedAt,
      status: 'ok',
      error: null
    }
    const deadline = (
      reset?: number,
      changes?: Partial<ProviderRateLimits>,
      window?: 'weeklyModel' | 'credits'
    ) =>
      accountHoldVerdict({
        cut: { turnItemId: 'turn', resetsAt, turnEndedAt, window },
        movedCut: false,
        awaitingRoom: false,
        relaunched: false,
        scope: {
          scope: 'host',
          account: {
            key: 'login',
            redeemedAt: reset,
            read: () => ({ ...reading, ...changes }),
            refresh: () => false
          }
        },
        hold: { cut: 'turn' },
        demand: recordQuotaDemand({ provider }),
        now,
        roomAt: () => undefined
      }).resetsAt
    expect(deadline(redeemedAt)).toBe(updatedAt)
    expect(deadline()).toBe(resetsAt)
    expect(deadline(turnEndedAt)).toBe(resetsAt)
    expect(deadline(redeemedAt, { updatedAt: redeemedAt - 1 })).toBe(resetsAt)
    expect(deadline(redeemedAt, { usageMetadata: { source: 'live-session' } })).toBe(resetsAt)
    expect(deadline(redeemedAt, { weekly: { ...weekly, usedPercent: 100 } })).toBe(resetsAt)
    expect(deadline(redeemedAt, { session: null })).toBe(resetsAt)
    expect(deadline(redeemedAt, {}, 'weeklyModel')).toBe(resetsAt)
    expect(deadline(redeemedAt, {}, 'credits')).toBe(resetsAt)
  }
)

it('keeps a stop on several windows held after a redemption', async () => {
  const now = 1_800_000_000_000
  const resetsAt = now + 3_600_000
  const updatedAt = now - 30_000
  const session = { usedPercent: 0, windowMinutes: 300, resetsAt, resetDescription: null }
  const reading: ProviderRateLimits = {
    provider: 'codex',
    session,
    weekly: { ...session, usedPercent: 0, windowMinutes: 10080 },
    updatedAt,
    status: 'ok',
    error: null
  }
  const deadlineOnly = { turnItemId: 'turn', turnEndedAt: now - 120_000, resetsAt }
  const holds = new UsageLimitAccountHolds()
  await holds.attribute(
    SESSION,
    {
      store: { getRecord: () => record() },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => false,
        accountUsage: async () => ({
          scope: 'host',
          account: {
            key: 'login',
            redeemedAt: now - 60_000,
            read: () => reading,
            refresh: () => false
          }
        })
      }
    },
    deadlineOnly,
    now
  )
  const severalWindows = usageLimitFromBlockers([
    { provider: 'codex', scope: 'window', minutes: 300, resetsAt },
    { provider: 'codex', scope: 'window', minutes: 10080, resetsAt }
  ])

  expect(holds.verdict(SESSION, deadlineOnly, now).resetsAt).toBe(updatedAt)
  expect(severalWindows?.window).toBeUndefined()
  expect(holds.verdict(SESSION, { ...deadlineOnly, ...severalWindows }, now).resetsAt).toBe(
    resetsAt
  )
})
