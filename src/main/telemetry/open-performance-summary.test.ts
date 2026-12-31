import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Store } from '../persistence/loading-store/store'
import { isHealthSampled } from './event-sampling'

type SentEvent = { event: string; properties: Record<string, unknown> }
const sentEvents: SentEvent[] = []

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0' }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({
    fetch: async (_url: string, options: RequestInit) => {
      const body = Buffer.from(await new Response(options.body).arrayBuffer())
      const json = body[0] === 0x1f ? gunzipSync(body) : body
      const { batch }: { batch: SentEvent[] } = JSON.parse(json.toString())
      sentEvents.push(...batch)
      return new Response('{}', { status: 200 })
    }
  })
}))

function findInstallId(sampled: boolean): string {
  for (let i = 0; i < 10_000; i += 1) {
    const id = `open-perf-install-${i}`
    if (isHealthSampled(id) === sampled) {
      return id
    }
  }
  throw new Error(`could not find installId with sampled=${String(sampled)}`)
}

function makeStore(installId: string): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      installId,
      existedBeforeTelemetryRelease: false
    }
  }
  const stub: Pick<Store, 'getActivityBarPosition' | 'getSettings' | 'updateSettings'> = {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
      return settings
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the Store methods used by the telemetry client.
  return stub as unknown as Store
}

function summaryRows(): Record<string, unknown>[] {
  return sentEvents
    .filter((entry) => entry.event === 'open_performance_summary')
    .map((entry) => {
      const {
        app_version: _a,
        platform: _p,
        arch: _ar,
        os_release: _os,
        install_id: _i,
        session_id: _s,
        orca_channel: _c,
        $process_person_profile: _pp,
        $lib: _l,
        $lib_version: _lv,
        $geoip_disable: _g,
        ...rest
      } = entry.properties
      return rest
    })
}

const SAMPLED_ID = findInstallId(true)
const UNSAMPLED_ID = findInstallId(false)

beforeEach(() => {
  vi.resetModules()
  sentEvents.length = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  for (const envVar of [
    'DO_NOT_TRACK',
    'ORCA_TELEMETRY_DISABLED',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ]) {
    vi.stubEnv(envVar, '')
  }
  vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
  vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_write_key')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('open_performance_summary', () => {
  it('sends counts exactly once across a UTC day change and a quit, keeping chat_first per app run', async () => {
    const { initTelemetry, shutdownTelemetry } = await import('./client')
    const { recordOpenPerformanceCount } = await import('./open-performance-summary')

    vi.setSystemTime(new Date('2026-12-24T23:59:00Z'))
    initTelemetry(makeStore(SAMPLED_ID), () => {})

    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'lt_300ms' })).toBe(true)
    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'lt_100ms' })).toBe(true)
    expect(recordOpenPerformanceCount({ kind: 'chat_failed', reason: 'unreadable' })).toBe(true)
    expect(
      recordOpenPerformanceCount({
        kind: 'workspace',
        first: true,
        band: 'lt_100ms',
        workspaceCountBucket: '1_5'
      })
    ).toBe(true)
    expect(
      recordOpenPerformanceCount({
        kind: 'workspace',
        first: false,
        band: 'lt_100ms',
        workspaceCountBucket: '6_20'
      })
    ).toBe(true)
    expect(recordOpenPerformanceCount({ kind: 'workspace_failed', reason: 'path_blocked' })).toBe(
      true
    )
    expect(recordOpenPerformanceCount({ kind: 'host_folders', band: 'lt_1s' })).toBe(true)
    expect(recordOpenPerformanceCount({ kind: 'host_folders_failed', reason: 'unreachable' })).toBe(
      true
    )
    expect(recordOpenPerformanceCount({ kind: 'host_folders', band: 'lt_100ms' })).toBe(false)
    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'not_a_band' })).toBe(false)

    vi.setSystemTime(new Date('2026-12-25T00:01:00Z'))
    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'lt_100ms' })).toBe(true)

    await shutdownTelemetry()
    await shutdownTelemetry()

    expect(summaryRows()).toEqual([
      {
        usage_day: '2026-12-24',
        sample_rate: 0.05,
        workspace_count_bucket: '6_20',
        chat_first_lt_300ms: 1,
        chat_later_lt_100ms: 1,
        chat_failed_unreadable: 1,
        workspace_first_lt_100ms: 1,
        workspace_repeat_lt_100ms: 1,
        workspace_failed_path_blocked: 1,
        host_folders_lt_1s: 1,
        host_folders_failed_unreachable: 1
      },
      {
        usage_day: '2026-12-25',
        sample_rate: 0.05,
        workspace_count_bucket: '6_20',
        chat_later_lt_100ms: 1
      }
    ])
  })

  it('adds task bands only to slow repeat switches in the daily row', async () => {
    const { initTelemetry, shutdownTelemetry } = await import('./client')
    const { recordOpenPerformanceCount } = await import('./open-performance-summary')

    vi.setSystemTime(new Date('2026-12-24T12:00:00Z'))
    initTelemetry(makeStore(SAMPLED_ID), () => {})

    const repeat = { kind: 'workspace', first: false }
    recordOpenPerformanceCount({ ...repeat, band: 'lt_1s', longTaskBand: 'none' })
    recordOpenPerformanceCount({ ...repeat, band: 'lt_3s', longTaskBand: '50_199ms' })
    recordOpenPerformanceCount({
      ...repeat,
      band: 'lt_10s',
      longTaskBand: '200ms_plus',
      recentFocus: true
    })
    recordOpenPerformanceCount({ ...repeat, band: 'lt_500ms', longTaskBand: '200ms_plus' })
    await shutdownTelemetry()

    expect(summaryRows()).toEqual([
      {
        usage_day: '2026-12-24',
        sample_rate: 0.05,
        workspace_repeat_lt_500ms: 1,
        workspace_repeat_lt_1s: 1,
        workspace_repeat_lt_3s: 1,
        workspace_repeat_lt_10s: 1,
        workspace_repeat_slow_long_task_none: 1,
        workspace_repeat_slow_long_task_50_199ms: 1,
        workspace_repeat_slow_long_task_200ms_plus: 1,
        workspace_repeat_slow_recent_focus: 1
      }
    ])
  })

  it('sends nothing after an opt-out and ignores unsampled installs', async () => {
    const { initTelemetry, setOptIn, shutdownTelemetry } = await import('./client')
    const { recordOpenPerformanceCount } = await import('./open-performance-summary')

    vi.setSystemTime(new Date('2026-12-24T12:00:00Z'))
    initTelemetry(makeStore(SAMPLED_ID), () => {})
    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'lt_100ms' })).toBe(true)
    await setOptIn('settings', false)
    // Opting right back in (without another IPC write) must not resurrect counts cleared by opt-out.
    await setOptIn('settings', true)
    await shutdownTelemetry()
    expect(summaryRows()).toEqual([])

    initTelemetry(makeStore(SAMPLED_ID), () => {})
    await setOptIn('settings', false)
    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'lt_300ms' })).toBe(false)
    await shutdownTelemetry()
    expect(summaryRows()).toEqual([])

    initTelemetry(makeStore(UNSAMPLED_ID), () => {})
    expect(recordOpenPerformanceCount({ kind: 'chat', band: 'lt_100ms' })).toBe(false)
    await shutdownTelemetry()
    expect(summaryRows()).toEqual([])
  })
})
