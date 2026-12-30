import { expect, it } from 'vitest'
import { mapCodexRpcRateLimits } from '../../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
import { mapClaudeUsageWindow } from '../../rate-limits/providers/claude/claude-usage-window'
import { launchUsage } from './managed-launch-usage'

it('never treats clamped or inferred display windows as evidence for a launch', () => {
  const now = 1_800_000_000_000
  const account = {
    id: 'a',
    email: 'a@example.test',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    managedHomePath: 'fixture'
  }
  const check = (duration: number | undefined, usedPercent: number) => {
    const reset = now / 1000 + 60
    const reading = mapCodexRpcRateLimits({
      rateLimits: {
        primary: { usedPercent, windowDurationMins: duration, resetsAt: reset },
        secondary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: reset }
      }
    })
    return launchUsage(
      { automaticAccountFiveHourPercent: 90 },
      'codex',
      account,
      {
        ...reading,
        updatedAt: now,
        usageMetadata: { readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null } }
      },
      undefined,
      now
    )
  }
  expect(check(undefined, 94)).toBeUndefined()
  expect(check(300, -1)).toBeUndefined()
  expect(check(300, 101)).toBeUndefined()
  expect(check(300, 90)).toEqual({ peak: 90, reached: true })
  expect(mapClaudeUsageWindow({ utilization: -1 }, 300)).toMatchObject({
    usedPercent: 0,
    estimated: true
  })
})
