import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AppUpdateOutcome as O } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import type { Store } from '../persistence/loading-store/store'
type Cap = { event: string; properties: Record<string, unknown> }
const { cap } = vi.hoisted(() => {
  const cap: Cap[] = []
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  return { cap }
})
vi.mock('posthog-node', () => {
  const ok = () => Promise.resolve()
  const b = { optedOut: false, optIn: ok, optOut: ok, flush: ok, shutdown: ok, on: () => () => {} }
  function PostHog() {
    return { ...b, capture: (m: Cap) => cap.push(m) }
  }
  return { PostHog }
})
vi.mock('#shared/app-lifecycle/app-environment', () => {
  const e = { getVersion: () => '1.5.0', isPackaged: () => false, getPath: () => tmpdir() }
  return { getAppEnvironment: () => e, hasAppEnvironment: () => true }
})
import { appOpenedSettingProps } from './app-opened-setting-props'
import { initTelemetry, shutdownTelemetry } from './client'
import { bindUpdaterTelemetrySession, recordAppUpdateOutcome } from './updater-telemetry'
import { recordUpdaterOutcome, setUpdaterOutcomeSink } from '../updater/lifecycle/updater-state'
import { reportUpdateBlockedMarker } from '../updater/update-blocked-marker'
type Out = (s: O['stage'], t: O['trigger'], r: O['result'], n: O['reason']) => O
const out: Out = (stage, trigger, result, reason) => ({ stage, trigger, result, reason })
const dl = (r: O['result'], n: O['reason']) => out('download', 'background', r, n)
const ins = (t: O['trigger'], r: O['result'], n: O['reason']) => out('install', t, r, n)
const parse = (v: unknown) => eventSchemas.app_update_outcome.safeParse(v).success
const evs = () => cap.filter((c) => c.event === 'app_update_outcome')
const boom = () => {
  throw new Error('exploded')
}
const dirs: string[] = []
const ENVS =
  'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'
function makeStore(optedIn: boolean, extra?: Partial<GlobalSettings>): Store {
  const telemetry = { installId: 't', optedIn, existedBeforeTelemetryRelease: false }
  const s: GlobalSettings = { ...getDefaultSettings('/tmp'), ...extra, telemetry }
  const stub = { getSettings: () => s, updateSettings: () => s, getRepos: () => [] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements telemetry methods.
  return { ...stub, getActivityBarPosition: () => 'top' as const } as unknown as Store
}
async function runSession(optedIn: boolean, fn: () => Promise<void> | void) {
  let start: (() => void) | undefined
  initTelemetry(makeStore(optedIn), (s) => void (start = s))
  await fn()
  start?.()
  await shutdownTelemetry()
}
beforeEach(() => ENVS.split(' ').forEach((k) => vi.stubEnv(k, '')))
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setUpdaterOutcomeSink(null)
  bindUpdaterTelemetrySession(null)
  await shutdownTelemetry()
  cap.length = 0
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
it('updater telemetry stamps mode, validates schema, respects consent, wires markers, and isolates sinks', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.04)
  const mode = (e?: Partial<GlobalSettings>) =>
    appOpenedSettingProps(makeStore(true, e).getSettings()).automatic_update_mode
  const got = [mode(), mode({ automaticUpdateMode: 'off' }), mode({ automaticUpdates: false })]
  expect(got).toEqual(['auto', 'off', 'notify'])
  const bad = { ...dl('failed', 'download_error'), errorMessage: 'secret path' }
  expect([parse(bad), parse(ins('quit', 'handoff', 'none'))]).toEqual([false, true])
  await runSession(false, () => recordUpdaterOutcome(dl('failed', 'download_stalled')))
  expect(evs()).toHaveLength(0)
  await runSession(true, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-blocked-marker-'))
    dirs.push(dir)
    const m = join(dir, 'update-blocked.txt')
    writeFileSync(m, '\uFEFFpid=4242\r\nimage=C:\\Users\\alice\\Orca.exe\r\n', 'utf16le')
    await reportUpdateBlockedMarker(m, vi.fn())
  })
  const events = evs()
  const props = events[0]?.properties ?? {}
  expect([events.length, 'imageName' in props, 'pid' in props]).toEqual([1, false, false])
  expect(props).toMatchObject({
    ...ins('unknown', 'deferred', 'blocked_by_process'),
    sample_rate: 0.05
  })
  setUpdaterOutcomeSink(boom)
  expect(() => recordUpdaterOutcome(dl('succeeded', 'none'))).not.toThrow()
  bindUpdaterTelemetrySession(boom)
  expect(recordAppUpdateOutcome(ins('manual', 'handoff', 'none'))).toBe(false)
})
it('samples app_update_outcome at 5% across outcomes including failures', async () => {
  const rand = vi.spyOn(Math, 'random').mockReturnValue(0.05)
  await runSession(true, () => {
    expect(recordAppUpdateOutcome(dl('failed', 'download_error'))).toBe(false)
    expect(recordAppUpdateOutcome(ins('manual', 'handoff', 'none'))).toBe(false)
    rand.mockReturnValue(0.049)
    expect(recordAppUpdateOutcome(dl('failed', 'download_error'))).toBe(true)
  })
  const events = evs()
  expect(events).toHaveLength(1)
  expect(events[0]?.properties).toMatchObject({
    ...dl('failed', 'download_error'),
    sample_rate: 0.05
  })
})
