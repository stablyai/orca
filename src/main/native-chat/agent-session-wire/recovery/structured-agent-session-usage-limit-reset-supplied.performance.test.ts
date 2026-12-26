import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  accountHoldVerdict,
  type UsageLimitAccountHold
} from './structured-agent-session-usage-limit-account-verdict'

const NOW = 1_800_000_000_000
const R = NOW + 60_000
const R2 = R + 60_000

// Guards PR #81079: resolving an unknown reset time must not add window scans to unchanged
// finite-reading verdict passes (400 / 4,000 usedPercent reads for 100 / 1,000 held chats).
it('keeps unchanged-pass window reads equal to main at 100 and 1,000 chats alongside real resolution', () => {
  const cut = { turnItemId: 't1', resetsAt: R, turnEndedAt: NOW }
  const demand = { provider: 'codex' as const, scope: 'all' as const }

  const measure = (chats: number) => {
    let reads = 0
    const reading: ProviderRateLimits = {
      provider: 'codex',
      session: {
        get usedPercent() {
          reads += 1
          return 100
        },
        windowMinutes: 300,
        resetsAt: R2,
        resetDescription: null
      },
      weekly: null,
      updatedAt: R + 30_000,
      error: null,
      status: 'ok'
    }
    const scope = { scope: 's', account: { key: 'a', read: () => reading, refresh: () => false } }
    const holds: UsageLimitAccountHold[] = Array.from({ length: chats }, () => ({ cut: 't1' }))
    const call = (hold: UsageLimitAccountHold) =>
      accountHoldVerdict({
        cut,
        movedCut: false,
        awaitingRoom: false,
        relaunched: false,
        scope,
        hold,
        demand,
        now: R + 40_000,
        roomAt: () => undefined
      })

    for (const hold of holds) {
      call(hold)
    }
    reads = 0
    for (const hold of holds) {
      call(hold)
      call(hold)
    }
    return reads
  }

  expect(measure(100)).toBe(400)
  expect(measure(1_000)).toBe(4_000)

  // Real resolution control: fails without the PR #81079 fix.
  const hold: UsageLimitAccountHold = { cut: 't1' }
  const readingWith = (updatedAt: number, resetsAt: number | null): ProviderRateLimits => ({
    provider: 'codex',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt, resetDescription: null },
    weekly: null,
    updatedAt,
    error: null,
    status: 'ok'
  })
  const ev = (reading: ProviderRateLimits) =>
    accountHoldVerdict({
      cut,
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: { scope: 's', account: { key: 'a', read: () => reading, refresh: () => false } },
      hold,
      demand,
      now: R + 40_000,
      roomAt: () => undefined
    })
  expect(ev(readingWith(R + 19_000, null)).unknownReset).toBe(true)
  expect(ev(readingWith(R + 30_000, R2))).toMatchObject({ unknownReset: false, resetsAt: R2 })
})
