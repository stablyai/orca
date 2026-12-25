import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { RuntimeHostStatusSnapshot } from '../../shared/remote-runtime/host-status/runtime-host-status'
import type { Store } from '../persistence/loading-store/store'
import {
  createHostRecoveryTracker,
  recordRemoteOutcome,
  observeManagedUpdatePromise
} from './remote-outcome-rollup'

const sent: { event: string; properties: Record<string, unknown> }[] = []
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0' }),
  hasAppEnvironment: () => true
}))
vi.mock('posthog-node', () => ({
  PostHog: class {
    on() {
      return () => {}
    }
    capture(message: (typeof sent)[number]) {
      sent.push(message)
    }
    optOut() {}
    shutdown() {}
  }
}))
vi.mock('./opt-out-capture', () => ({ captureOptOutThenOptOutSdk: async () => {} }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  sent.length = 0
})

async function start(prefix = '0', sharingResumedDay?: string) {
  const ci = 'CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'
  for (const v of [...ci.split(' '), 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']) {
    vi.stubEnv(v, '')
  }
  vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
  vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'test')
  const client = await import('./client')
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      installId: `${prefix}1111111-1111-4111-8111-111111111111`,
      sharingWasOff: false,
      sharingResumedDay,
      existedBeforeTelemetryRelease: false
    }
  }
  const store: Pick<Store, 'getSettings' | 'updateSettings'> = {
    getSettings: () => settings,
    updateSettings: (patch) => (settings = { ...settings, ...patch })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings access is needed for these events.
  client.initTelemetry(store as Store, () => {})
  return { ...client, reads: vi.spyOn(store, 'getSettings') }
}

const snap = (patch: Partial<RuntimeHostStatusSnapshot>): RuntimeHostStatusSnapshot => ({
  environmentId: 'env-1',
  pairingRevision: 1,
  sequence: 1,
  checkedAt: 100,
  status: null,
  verification: 'verified',
  transport: 'ready',
  ...patch
})

describe('remote-outcome-rollup', () => {
  it.each(['0', '1'])('bounds invalid renderer calls for cohort %s', async (prefix) => {
    const limit = prefix === '0' ? 30 : 0
    const client = await start(prefix)
    const burst = vi.spyOn(await import('./burst-cap'), 'consumeBurstToken')
    const validate = vi.spyOn(await import('./validator'), 'validate')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const invalid = { key: 'browser_ok' as const, extra: true }
    for (let i = 0; i < 60; i++) {
      expect(client.track('remote_outcome_observed', invalid)).toBe(false)
    }
    expect(client.reads).toHaveBeenCalledTimes(limit)
    expect(validate).toHaveBeenCalledTimes(limit)
    expect(recordRemoteOutcome('host_ok')).toBe(prefix === '0')
    expect(burst).not.toHaveBeenCalled()
    await client.shutdownTelemetry()
  })

  it('keeps upload and browser observations when item reads exhaust their allowance', async () => {
    const client = await start()
    vi.spyOn(performance, 'now').mockReturnValue(100)
    for (let i = 0; i < 31; i++) {
      expect(client.track('remote_outcome_observed', { key: 'bot_item_show_ok' })).toBe(i < 30)
    }
    expect(client.track('remote_outcome_observed', { key: 'upload_initial_stalled' })).toBe(true)
    expect(client.track('remote_outcome_observed', { key: 'browser_ok' })).toBe(true)
    await client.shutdownTelemetry()
  })

  it.each([2, 12])('caps summaries over %i days with no shared budget', async (days) => {
    const client = await start()
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01'))
    const budget = await import('./burst-cap')
    let time = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (time += 2_000))
    for (let i = 0; i < 1_000; i++) {
      expect(budget.consumeBurstToken('app_opened')).toBe(true)
    }
    expect(budget.hasTelemetrySessionBudget()).toBe(false)
    for (let i = 0; i < 2; i++) {
      expect(client.track('remote_outcome_observed', { key: 'browser_ok' })).toBe(true)
    }
    expect(client.track('remote_outcome_observed', { key: 'bot_item_show_ok' })).toBe(true)
    expect(client.track('remote_outcome_observed', { key: 'bot_item_show_timeout' })).toBe(true)
    vi.stubEnv('DO_NOT_TRACK', '1')
    expect(recordRemoteOutcome('host_ok')).toBe(false)
    vi.stubEnv('DO_NOT_TRACK', '')
    for (let day = 2; day <= days; day++) {
      now.mockReturnValue(Date.UTC(2026, 0, day))
      recordRemoteOutcome('host_ok')
    }
    await client.shutdownTelemetry()
    expect(sent).toHaveLength(Math.min(10, days))
    expect(sent.slice(0, 2)).toMatchObject([
      {
        event: 'remote_outcomes_daily',
        properties: {
          usage_day: '2026-01-01',
          browser_ok: 2,
          bot_item_show_ok: 1,
          bot_item_show_timeout: 1
        }
      },
      { event: 'remote_outcomes_daily', properties: { usage_day: '2026-01-02', host_ok: 1 } }
    ])
  })

  it.each(['2026-01-01', 'bad', '2025-02-30'])('rejects unsafe day %s', async (day) => {
    const client = await start('0', day)
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-02'))
    expect(recordRemoteOutcome('host_ok')).toBe(true)
    await client.shutdownTelemetry()
    expect(sent).toEqual([])
  })

  it('discards held and pending counts before opt-out finishes', async () => {
    const client = await start()
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01'))
    expect(recordRemoteOutcome('host_ok')).toBe(true)
    now.mockReturnValue(Date.parse('2026-01-02'))
    expect(recordRemoteOutcome('host_ok')).toBe(true)
    const done = client.setOptIn('settings', false)
    expect(recordRemoteOutcome('host_ok')).toBe(false)
    await done
    client.telemetrySettings()!.optedIn = true
    await client.shutdownTelemetry()
    expect(sent).toEqual([])
  })

  it('tracks paired host first-recovery and latches failures across repeated polls', () => {
    const keys: string[] = []
    const track = createHostRecoveryTracker((k) => keys.push(k))

    track(snap({ verification: 'checking', transport: 'unknown', checkedAt: 0 }))
    track(snap({ verification: 'verified', transport: 'ready', checkedAt: 100 }))
    expect(keys).toEqual([])

    track(snap({ verification: 'verified', transport: 'disconnected', checkedAt: 100 }))
    track(snap({ verification: 'unavailable', transport: 'disconnected', checkedAt: 100 }))
    track(snap({ verification: 'checking', transport: 'ready', checkedAt: 100 }))
    track(snap({ verification: 'verified', transport: 'ready', checkedAt: 200 }))
    expect(keys).toEqual(['host_ok'])

    track(snap({ verification: 'verified', transport: 'disconnected', checkedAt: 200 }))
    track(snap({ verification: 'unavailable', transport: 'disconnected', checkedAt: 200 }))
    track(snap({ verification: 'unavailable', transport: 'disconnected', checkedAt: 300 }))
    track(snap({ verification: 'unavailable', transport: 'disconnected', checkedAt: 400 }))
    track(snap({ verification: 'unavailable', transport: 'ready', checkedAt: 500 }))
    expect(keys).toEqual(['host_ok', 'host_transport_down'])

    track(snap({ verification: 'verified', transport: 'ready', checkedAt: 600 }))
    track(snap({ verification: 'verified', transport: 'disconnected', checkedAt: 600 }))
    track(
      snap({
        verification: 'blocked',
        blockedReason: 'access-revoked',
        transport: 'disconnected',
        checkedAt: 600
      })
    )
    expect(keys).toEqual(['host_ok', 'host_transport_down', 'host_access_revoked'])

    track(snap({ verification: 'verified', transport: 'ready', checkedAt: 700 }))
    track(snap({ verification: 'verified', transport: 'disconnected', checkedAt: 700 }))
    track(
      snap({ retired: true, verification: 'blocked', transport: 'disconnected', checkedAt: 700 })
    )
    expect(keys).toEqual(['host_ok', 'host_transport_down', 'host_access_revoked'])
  })

  it('records managed SSH update promise outcomes once and stays silent on abort', async () => {
    const events: unknown[] = []
    const emit = (p: unknown) => events.push(p)
    await observeManagedUpdatePromise(
      Promise.resolve({
        outcome: 'updated',
        activeVersion: '1.0.0',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observeManagedUpdatePromise only reads outcome and code.
        environment: {} as never
      }),
      undefined,
      emit
    )
    await observeManagedUpdatePromise(
      Promise.resolve({
        outcome: 'deferred',
        candidateVersion: '1.0.0',
        code: 'orcad_update_terminals_running',
        reason: 'busy'
      }),
      undefined,
      emit
    )
    await expect(
      observeManagedUpdatePromise(Promise.reject(new Error('boom')), undefined, emit)
    ).rejects.toThrow('boom')
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' })
    await expect(
      observeManagedUpdatePromise(Promise.reject(abortErr), undefined, emit)
    ).rejects.toThrow('aborted')
    expect(events).toEqual([
      { source: 'ssh_managed', result: 'ok', reason: 'none' },
      { source: 'ssh_managed', result: 'deferred', reason: 'live_terminals' },
      { source: 'ssh_managed', result: 'failed', reason: 'managed_update_failed' }
    ])
  })
})
