import { describe, expect, it } from 'vitest'
import { RunCreateParams } from '../../shared/rpc-contract/orchestration/orchestration-runs-params'
import { mailboxWakeCallOptions, mailboxWakePolicyFromFlags } from './mailbox-wake-options'

const run = { objective: 'compile', from: 'term_coordinator' }
const flags = (values: Record<string, string | boolean>) =>
  mailboxWakePolicyFromFlags(new Map(Object.entries(values)))

describe('Run mailbox wake settings', () => {
  it('keeps opt-out absent, and round trips a bounded count and duration from CLI to RPC', () => {
    expect(flags({})).toBeUndefined()
    expect(RunCreateParams.parse(run)).toEqual(run)
    expect(flags({ 'wake-every': '4' })).toEqual({ wakeEvery: 4, wakeDeadlineMs: 60_000 })
    const wakePolicy = flags({ 'wake-every': '50', 'wake-deadline': '7s' })
    expect(RunCreateParams.parse({ ...run, wakePolicy })).toEqual({
      ...run,
      wakePolicy: { wakeEvery: 50, wakeDeadlineMs: 7_000 }
    })
  })

  it('rejects impossible quorums and timers instead of silently falling back or overflowing', () => {
    expect(() => flags({ 'wake-deadline': '60s' })).toThrow()
    for (const every of [true, '1', '51', '3.1', '2e1']) {
      expect(() => flags({ 'wake-every': every })).toThrow()
    }
    for (const deadline of [true, '0s', '1.5s', '60', '2147484s']) {
      expect(() => flags({ 'wake-every': '2', 'wake-deadline': deadline })).toThrow()
    }
    for (const wakePolicy of [
      { wakeEvery: 4 },
      { wakeEvery: 51, wakeDeadlineMs: 10_000 },
      { wakeEvery: 3, wakeDeadlineMs: 2_147_483_648 },
      { wakeEvery: 3, wakeDeadlineMs: 0 }
    ]) {
      expect(RunCreateParams.safeParse({ ...run, wakePolicy }).success).toBe(false)
    }
  })

  it('does not allow an older recipient to discard the settings and create a default Run', () => {
    const params = { ...run, wakePolicy: { wakeEvery: 2, wakeDeadlineMs: 15_000 } }
    const select = mailboxWakeCallOptions(params).requestSelection!.paramsForStatus
    for (const status of [
      null,
      {},
      { capabilities: [] },
      { capabilities: 'orchestration.mailbox-wake-policy.v1' }
    ]) {
      expect(() => select(status)).toThrow(
        expect.objectContaining({ code: 'unsupported_capability' })
      )
    }
    expect(select({ capabilities: ['orchestration.mailbox-wake-policy.v1'] })).toEqual(params)
  })
})
