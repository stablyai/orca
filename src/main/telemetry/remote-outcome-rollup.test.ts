import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { remoteOutcomesEventSchemas } from '#shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import type { Store } from '../persistence/loading-store/store'
import {
  bindRemoteOutcomeSession,
  clearRemoteOutcomes,
  flushRemoteOutcomes,
  recordRemoteOutcome,
  rollUpRemoteOutcome
} from './remote-outcome-rollup'

beforeEach(() => {
  vi.useFakeTimers()
  clearRemoteOutcomes()
})

afterEach(() => {
  clearRemoteOutcomes()
  vi.useRealTimers()
})

describe('remote outcome rollup passive page-restart counters', () => {
  it('never sends a row for restart-only days, includes restart counts with other outcomes, and respects opt-out', () => {
    const emitted: Record<string, unknown>[] = []
    const installId = '01111111-1111-4111-8111-111111111111'
    let optedIn = true
    const store = {
      getSettings: () =>
        createGlobalSettingsFixture({
          telemetry: { optedIn, installId, existedBeforeTelemetryRelease: false }
        })
    } as unknown as Store
    bindRemoteOutcomeSession(
      store,
      () => installId,
      (_n, row) => {
        emitted.push(row)
        return true
      }
    )

    expect(rollUpRemoteOutcome('client_hosted_page_recover_ok')).toBe(false)
    expect(
      remoteOutcomesEventSchemas.remote_outcome_observed.safeParse({
        key: 'client_hosted_page_recover_wake_failed'
      }).success
    ).toBe(false)

    vi.setSystemTime(Date.parse('2027-01-01T10:00:00.000Z'))
    expect(rollUpRemoteOutcome('client_hosted_page_restart_ok')).toBe(true)
    expect(rollUpRemoteOutcome('client_hosted_page_restart_unavailable')).toBe(true)
    flushRemoteOutcomes(true)
    expect(emitted).toEqual([])

    expect(rollUpRemoteOutcome('client_hosted_page_restart_not_loaded')).toBe(true)
    vi.setSystemTime(Date.parse('2027-01-02T01:00:00.000Z'))
    expect(rollUpRemoteOutcome('host_ok')).toBe(true)
    expect(rollUpRemoteOutcome('client_hosted_page_restart_ok')).toBe(true)
    expect(rollUpRemoteOutcome('client_hosted_page_restart_ended')).toBe(true)
    flushRemoteOutcomes(true)
    expect(emitted).toHaveLength(1)
    expect(remoteOutcomesEventSchemas.remote_outcomes_daily.parse(emitted[0])).toEqual({
      usage_day: '2027-01-02',
      host_ok: 1,
      client_hosted_page_restart_ok: 1,
      client_hosted_page_restart_ended: 1
    })

    emitted.length = 0
    optedIn = false
    clearRemoteOutcomes()
    expect(recordRemoteOutcome('host_ok')).toBe(false)
    expect(recordRemoteOutcome('client_hosted_page_restart_ok')).toBe(false)
    flushRemoteOutcomes(true)
    expect(emitted).toEqual([])
  })
})
