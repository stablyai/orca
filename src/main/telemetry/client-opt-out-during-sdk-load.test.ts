import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { Store } from '../persistence/loading-store/store'
import type * as LinuxPlatformPropsModule from './linux-platform-props'
import type { LinuxAppOpenedProps } from './linux-platform-props'

const mocks = vi.hoisted(
  (): {
    sdkLoad: PromiseWithResolvers<void>
    linuxPropsRead: Promise<LinuxAppOpenedProps | undefined> | null
  } => ({
    sdkLoad: Promise.withResolvers<void>(),
    linuxPropsRead: null
  })
)
const sentEvents: string[] = []
const ORIGINAL_PLATFORM = process.platform
const PRIOR_UTC_DAY = 20_000

vi.mock('posthog-node', async (importOriginal) => {
  await mocks.sdkLoad.promise
  return importOriginal()
})

vi.mock('./linux-platform-props', async (importOriginal) => {
  const actual = await importOriginal<typeof LinuxPlatformPropsModule>()
  return {
    ...actual,
    readLinuxAppOpenedProps: () => mocks.linuxPropsRead ?? actual.readLinuxAppOpenedProps()
  }
})

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0' }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({
    fetch: async (_url: string, options: RequestInit) => {
      const body = Buffer.from(await new Response(options.body).arrayBuffer())
      const json = body[0] === 0x1f ? gunzipSync(body) : body
      const { batch }: { batch: { event: string }[] } = JSON.parse(json.toString())
      sentEvents.push(...batch.map(({ event }) => event))
      return new Response('{}', { status: 200 })
    }
  })
}))

function makeStore(telemetryPatch?: Partial<NonNullable<GlobalSettings['telemetry']>>): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false,
      ...telemetryPatch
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the Store methods used by the client.
  return stub as unknown as Store
}

beforeEach(() => {
  vi.resetModules()
  mocks.sdkLoad = Promise.withResolvers<void>()
  mocks.linuxPropsRead = null
  sentEvents.length = 0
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
  Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM })
  mocks.linuxPropsRead = null
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('sends nothing tracked after an opt-out that is still waiting for the SDK to load', async () => {
  const { initTelemetry, isTelemetryEnabled, setOptIn, shutdownTelemetry, track } =
    await import('./client')
  const store = makeStore()
  initTelemetry(store, () => {})
  expect(track('app_opened', {})).toBe(true)

  const optOut = setOptIn('settings', false)
  expect(isTelemetryEnabled()).toBe(false)
  expect(track('telemetry_opted_in', { via: 'settings' })).toBe(false)
  mocks.sdkLoad.resolve()
  await optOut
  expect(store.getSettings().telemetry?.optedIn).toBe(false)

  await setOptIn('settings', true)
  const { readLinuxAppOpenedProps } = await import('./linux-platform-props')
  await readLinuxAppOpenedProps()
  await Promise.resolve()
  expect(isTelemetryEnabled()).toBe(true)
  await shutdownTelemetry()
  expect(sentEvents.slice(0, 2)).toEqual(['app_opened', 'telemetry_opted_out'])
  expect(new Set(sentEvents.slice(2))).toEqual(new Set(['app_opened', 'telemetry_opted_in']))
  expect(sentEvents).toHaveLength(4)
})

it('flushes pending Linux app_opened and picker accepts before shutdown without letting a late read run after shutdown', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' })
  mocks.sdkLoad.resolve()
  const delayedRead = Promise.withResolvers<LinuxAppOpenedProps>()
  mocks.linuxPropsRead = delayedRead.promise

  const store = makeStore({
    sharingWasOff: false,
    pickerAccepts: { day: PRIOR_UTC_DAY, counts: [['codex', 'skill', 3]] }
  })
  const { initTelemetry, shutdownTelemetry, trackAppOpenedOnce } = await import('./client')

  initTelemetry(store, () => {})
  trackAppOpenedOnce()
  expect(sentEvents).toEqual([])
  expect(store.getSettings().telemetry?.pickerAccepts?.counts).toEqual([['codex', 'skill', 3]])

  await shutdownTelemetry()
  expect(sentEvents).toEqual(['app_opened', 'native_chat_picker_accepts_daily'])
  expect(store.getSettings().telemetry?.pickerAccepts?.counts).toEqual([])

  // Seed fresh unsent counts after shutdown to prove the late callback cannot clear or emit them.
  store.updateSettings({
    telemetry: {
      ...store.getSettings().telemetry!,
      pickerAccepts: { day: PRIOR_UTC_DAY, counts: [['claude-code', 'command', 2]] }
    }
  })
  delayedRead.resolve({
    linux_package_type: 'deb',
    linux_distro_id: 'ubuntu',
    linux_repo_configured: false
  })
  await delayedRead.promise
  await Promise.resolve()
  await Promise.resolve()

  expect(sentEvents).toEqual(['app_opened', 'native_chat_picker_accepts_daily'])
  expect(store.getSettings().telemetry?.pickerAccepts).toEqual({
    day: PRIOR_UTC_DAY,
    counts: [['claude-code', 'command', 2]]
  })
})

it('blocks pending Linux app_opened on shutdown and preserves unsent picker counts after opt-out', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' })
  mocks.sdkLoad.resolve()
  const delayedRead = Promise.withResolvers<LinuxAppOpenedProps>()
  mocks.linuxPropsRead = delayedRead.promise

  const store = makeStore({
    sharingWasOff: false,
    pickerAccepts: { day: PRIOR_UTC_DAY, counts: [['codex', 'skill', 3]] }
  })
  const { initTelemetry, setOptIn, shutdownTelemetry, trackAppOpenedOnce } =
    await import('./client')

  initTelemetry(store, () => {})
  trackAppOpenedOnce()
  await setOptIn('settings', false)
  await shutdownTelemetry()

  delayedRead.resolve({
    linux_package_type: 'deb',
    linux_distro_id: 'ubuntu',
    linux_repo_configured: false
  })
  await delayedRead.promise
  await Promise.resolve()
  await Promise.resolve()

  expect(sentEvents).toEqual(['telemetry_opted_out'])
  expect(store.getSettings().telemetry?.pickerAccepts).toEqual({
    day: PRIOR_UTC_DAY,
    counts: [['codex', 'skill', 3]]
  })
})
