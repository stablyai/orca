import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL } from '#shared/backend/backend-telemetry-ipc-channels'
import {
  DESKTOP_TELEMETRY_HTTP_FETCH_METHOD,
  type DesktopHttpFetchParams
} from '#shared/backend/desktop-http-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Store } from '../persistence/loading-store/store'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendServiceCleanup } from './service-composition'

type SentEvent = {
  event: string
  uuid?: string
  properties: Record<string, unknown>
}

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.5.0',
    getAppPath: () => '/tmp/orca-test-app'
  }),
  hasAppEnvironment: () => true
}))

const LAUNCH_ID = '22222222-2222-4222-8222-222222222222'
const INSTALL_ID = '11111111-1111-4111-8111-111111111111'

function makeStore(initial?: Partial<GlobalSettings['telemetry']>): {
  store: Store
  readSettings: () => GlobalSettings
} {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      installId: INSTALL_ID,
      existedBeforeTelemetryRelease: false,
      ...initial
    }
  }
  const stub = {
    getActivityBarPosition: () => 'side' as const,
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = {
        ...settings,
        ...patch,
        ...(patch.telemetry ? { telemetry: { ...settings.telemetry, ...patch.telemetry } } : {})
      }
      return settings
    },
    flushPendingOrThrowAsync: async () => {},
    parts: {
      projects: { getRepoCount: () => 0 },
      preferences: { getOnboarding: () => ({ outcome: null, lastCompletedStep: null }) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the Store methods read by backend telemetry host.
  return { store: stub as unknown as Store, readSettings: () => settings }
}

function makeRelayCollector() {
  const sent: SentEvent[] = []
  let resolveFirstAppOpened: (() => void) | null = null
  const firstAppOpenedSent = new Promise<void>((resolve) => {
    resolveFirstAppOpened = resolve
  })
  const control = {
    call: vi.fn(async (method: string, params: unknown) => {
      expect(method).toBe(DESKTOP_TELEMETRY_HTTP_FETCH_METHOD)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test verifies params sent by createDesktopHttpRelayFetch.
      const req = params as DesktopHttpFetchParams
      expect(typeof req.body).toBe('string')
      const payload = JSON.parse(req.body!) as { batch: SentEvent[] }
      sent.push(...payload.batch)
      if (payload.batch.some((e) => e.event === 'app_opened')) {
        resolveFirstAppOpened?.()
        resolveFirstAppOpened = null
      }
      return {
        status: 200,
        statusText: 'OK',
        url: req.url,
        redirected: false,
        headers: [['content-type', 'application/json']],
        body: '{}',
        bodyEncoding: 'text'
      }
    })
  }
  return { sent, control, firstAppOpenedSent }
}

beforeEach(() => {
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

afterEach(async () => {
  const { shutdownTelemetry } = await import('../telemetry/client')
  await shutdownTelemetry()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('backend telemetry host across backend death and restart', () => {
  it('keeps one app_opened event id when the backend is killed after app_opened and marks replacement events', async () => {
    const { appOpenedEventIdForLaunch } = await import('../telemetry/client')
    const { installBackendTelemetry } = await import('./backend-telemetry-host')
    const expectedId = appOpenedEventIdForLaunch(LAUNCH_ID)

    // 1. First backend sends app_opened through main's HTTP relay and saves the launch id on flush.
    const { store, readSettings } = makeStore()
    const relay = makeRelayCollector()
    const cleanups1: BackendServiceCleanup[] = []
    const host1 = installBackendTelemetry({
      config: {
        desktopLaunchId: LAUNCH_ID,
        backendRestarted: false
      },
      store,
      control: relay.control,
      registerCleanup: (fn) => cleanups1.push(fn)
    })
    const ipc1 = createBackendCoreIpcHost()
    const disposeIpc1 = host1.registerIpcHandlers(ipc1.registrar)
    ipc1.notify({
      channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
      senderId: 0,
      args: []
    })
    // Run cleanups on first backend to flush app_opened before simulating death.
    for (const cleanup of cleanups1.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeIpc1()
    ipc1.dispose()
    await relay.firstAppOpenedSent

    const firstAppOpened = relay.sent.filter((e) => e.event === 'app_opened')
    expect(firstAppOpened).toHaveLength(1)
    expect(firstAppOpened[0]?.uuid).toBe(expectedId)
    expect(firstAppOpened[0]?.properties.session_id).toBe(LAUNCH_ID)
    expect(firstAppOpened[0]?.properties.desktop_core_owner).toBe('backend')

    // 2. Replacement backend starts after a crash before appOpenedLastLaunchId reached disk:
    // main repeats window-loaded, so any repeat app_opened must carry the exact same event id.
    const cleanups2: BackendServiceCleanup[] = []
    const { store: unpersistedStore } = makeStore()
    const host2 = installBackendTelemetry({
      config: {
        desktopLaunchId: LAUNCH_ID,
        backendRestarted: true
      },
      store: unpersistedStore,
      control: relay.control,
      registerCleanup: (fn) => cleanups2.push(fn)
    })
    const ipc2 = createBackendCoreIpcHost()
    const disposeIpc2 = host2.registerIpcHandlers(ipc2.registrar)
    ipc2.notify({
      channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
      senderId: 0,
      args: []
    })
    const trackedAfterRestart = await ipc2.invoke(
      {
        channel: 'telemetry:track',
        senderId: 1,
        args: ['agent_dashboard_opened', { surface: 'in_window' }]
      },
      new AbortController().signal
    )
    expect(trackedAfterRestart).toBe(true)
    for (const cleanup of cleanups2.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeIpc2()
    ipc2.dispose()

    const appOpenedAfterCrash = relay.sent.filter((e) => e.event === 'app_opened')
    expect(new Set(appOpenedAfterCrash.map((e) => e.uuid))).toEqual(new Set([expectedId]))
    const dashboardOpened = relay.sent.filter((e) => e.event === 'agent_dashboard_opened')
    expect(dashboardOpened).toHaveLength(1)
    expect(dashboardOpened[0]?.properties.session_id).toBe(LAUNCH_ID)
    expect(dashboardOpened[0]?.properties.desktop_core_owner).toBe('backend_restarted')

    // 3. Replacement backend with persisted appOpenedLastLaunchId does not send app_opened again.
    const persisted = makeStore({ appOpenedLastLaunchId: LAUNCH_ID })
    expect(readSettings().telemetry?.installId).toBe(INSTALL_ID)
    const countBeforePersistedRestart = relay.sent.filter((e) => e.event === 'app_opened').length
    const cleanups3: BackendServiceCleanup[] = []
    const host3 = installBackendTelemetry({
      config: {
        desktopLaunchId: LAUNCH_ID,
        backendRestarted: true
      },
      store: persisted.store,
      control: relay.control,
      registerCleanup: (fn) => cleanups3.push(fn)
    })
    const ipc3 = createBackendCoreIpcHost()
    const disposeIpc3 = host3.registerIpcHandlers(ipc3.registrar)
    ipc3.notify({
      channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
      senderId: 0,
      args: []
    })
    for (const cleanup of cleanups3.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeIpc3()
    ipc3.dispose()
    expect(relay.sent.filter((e) => e.event === 'app_opened')).toHaveLength(
      countBeforePersistedRestart
    )
  })
})
