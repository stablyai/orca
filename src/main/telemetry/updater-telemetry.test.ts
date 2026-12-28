import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import type { Store } from '../persistence/loading-store/store'

type Captured = { event: string; properties: Record<string, unknown> }
const { captured } = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  const list: Captured[] = []
  return { captured: list }
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture(msg: Captured) {
      captured.push(msg)
    }
    optIn = () => Promise.resolve()
    optOut = () => Promise.resolve()
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))
vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.5.0',
    isPackaged: () => false,
    getPath: () => tmpdir()
  }),
  hasAppEnvironment: () => true
}))

import { appOpenedSettingProps } from './app-opened-setting-props'
import { initTelemetry, shutdownTelemetry } from './client'
import { bindUpdaterTelemetrySession, recordAppUpdateOutcome } from './updater-telemetry'
import { recordUpdaterOutcome, setUpdaterOutcomeSink } from '../updater/lifecycle/updater-state'
import { reportUpdateBlockedMarker } from '../updater/update-blocked-marker'

const tempDirs: string[] = []

function makeStore(optedIn: boolean, extra?: Partial<GlobalSettings>): Store {
  const settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    ...extra,
    telemetry: { installId: 'install-updater-test', optedIn, existedBeforeTelemetryRelease: false }
  }
  const stub = {
    getSettings: () => settings,
    updateSettings: () => settings,
    getActivityBarPosition: () => 'top' as const,
    getRepos: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store stub implements every method read by initTelemetry and appOpenedSettingProps.
  return stub as unknown as Store
}

const TELEMETRY_OVERRIDE_ENV_VARS = [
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
] as const

beforeEach(() => {
  for (const envVar of TELEMETRY_OVERRIDE_ENV_VARS) {
    vi.stubEnv(envVar, '')
  }
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await shutdownTelemetry()
  captured.length = 0
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('updater telemetry', () => {
  it('stamps resolved automatic_update_mode onto app_opened setting props', () => {
    expect(appOpenedSettingProps(makeStore(true).getSettings()).automatic_update_mode).toBe('auto')
    expect(
      appOpenedSettingProps(makeStore(true, { automaticUpdateMode: 'off' }).getSettings())
        .automatic_update_mode
    ).toBe('off')
    expect(
      appOpenedSettingProps(makeStore(true, { automaticUpdates: false }).getSettings())
        .automatic_update_mode
    ).toBe('notify')
  })

  it('emits fixed-enum app_update_outcome when opted in, suppresses when opted out, and rejects extra fields', async () => {
    // Schema rejects raw error text or undeclared properties.
    expect(
      eventSchemas.app_update_outcome.safeParse({
        stage: 'download',
        trigger: 'background',
        result: 'failed',
        reason: 'download_error',
        errorMessage: 'secret path'
      }).success
    ).toBe(false)

    // Opted out: emits nothing.
    const starts: (() => void)[] = []
    initTelemetry(makeStore(false), (start) => {
      starts.push(start)
    })
    recordUpdaterOutcome({
      stage: 'download',
      trigger: 'background',
      result: 'failed',
      reason: 'download_stalled'
    })
    starts.pop()?.()
    await shutdownTelemetry()
    expect(captured.filter((c) => c.event === 'app_update_outcome')).toHaveLength(0)

    // Opted in: emits fixed enum fields including update-blocked marker wiring.
    initTelemetry(makeStore(true), (start) => {
      starts.push(start)
    })
    const dir = mkdtempSync(join(tmpdir(), 'orca-blocked-marker-'))
    tempDirs.push(dir)
    const markerPath = join(dir, 'update-blocked.txt')
    writeFileSync(markerPath, '\uFEFFpid=4242\r\nimage=C:\\Users\\alice\\Orca.exe\r\n', 'utf16le')
    await reportUpdateBlockedMarker(markerPath, vi.fn())
    starts.pop()?.()
    await shutdownTelemetry()

    const events = captured.filter((c) => c.event === 'app_update_outcome')
    expect(events).toHaveLength(1)
    expect(events[0]?.properties).toMatchObject({
      stage: 'install',
      trigger: 'quit',
      result: 'deferred',
      reason: 'blocked_by_process'
    })
    expect(events[0]?.properties).not.toHaveProperty('imageName')
    expect(events[0]?.properties).not.toHaveProperty('pid')
  })

  it('accepts handoff install outcomes and isolates throwing telemetry sinks', () => {
    expect(
      eventSchemas.app_update_outcome.safeParse({
        stage: 'install',
        trigger: 'quit',
        result: 'handoff',
        reason: 'none'
      }).success
    ).toBe(true)

    setUpdaterOutcomeSink(() => {
      throw new Error('sink exploded')
    })
    expect(() =>
      recordUpdaterOutcome({
        stage: 'download',
        trigger: 'background',
        result: 'succeeded',
        reason: 'none'
      })
    ).not.toThrow()
    setUpdaterOutcomeSink(null)

    bindUpdaterTelemetrySession(() => {
      throw new Error('tracker exploded')
    })
    expect(
      recordAppUpdateOutcome({
        stage: 'install',
        trigger: 'manual',
        result: 'handoff',
        reason: 'none'
      })
    ).toBe(false)
    bindUpdaterTelemetrySession(null)
  })
})
