import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD
} from '#shared/backend/backend-telemetry-ipc-channels'
import {
  DESKTOP_TELEMETRY_BATCH_URL,
  DESKTOP_TELEMETRY_HTTP_FETCH_METHOD,
  DesktopTelemetryHttpFetchParamsSchema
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

function makeStore(
  initial?: Partial<GlobalSettings['telemetry']>,
  overrides?: {
    browserExtensionsEnabled?: boolean
    onUpdateSettings?: (patch: Partial<GlobalSettings>) => void
  }
): {
  store: Store
  readSettings: () => GlobalSettings
} {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    ...(overrides?.browserExtensionsEnabled !== undefined
      ? { browserExtensionsEnabled: overrides.browserExtensionsEnabled }
      : {}),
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
    getUI: () => ({
      contextualToursSeenIds: [],
      featureInteractions: {}
    }),
    updateSettings: (patch: Partial<GlobalSettings>) => {
      overrides?.onUpdateSettings?.(patch)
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

function parseBatchEvents(rawBody: string | null): SentEvent[] {
  const parsed: unknown = JSON.parse(rawBody ?? '')
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('batch' in parsed) ||
    !Array.isArray(parsed.batch)
  ) {
    throw new Error('Expected PostHog batch payload')
  }
  const events: SentEvent[] = []
  for (const item of parsed.batch) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'event' in item &&
      typeof item.event === 'string'
    ) {
      events.push({
        event: item.event,
        uuid: 'uuid' in item && typeof item.uuid === 'string' ? item.uuid : undefined,
        properties:
          'properties' in item && typeof item.properties === 'object' && item.properties !== null
            ? Object.fromEntries(Object.entries(item.properties))
            : {}
      })
    }
  }
  return events
}

function makeRelayCollector(options?: { hasExtensions?: boolean | (() => Promise<boolean>) }) {
  const sent: SentEvent[] = []
  let extensionReads = 0
  let resolveFirstAppOpened: (() => void) | null = null
  const firstAppOpenedSent = new Promise<void>((resolve) => {
    resolveFirstAppOpened = resolve
  })
  const control = {
    call: vi.fn(async (method: string, params: unknown) => {
      if (method === DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD) {
        extensionReads += 1
        return typeof options?.hasExtensions === 'function'
          ? await options.hasExtensions()
          : (options?.hasExtensions ?? false)
      }
      expect(method).toBe(DESKTOP_TELEMETRY_HTTP_FETCH_METHOD)
      const req = DesktopTelemetryHttpFetchParamsSchema.parse(params)
      expect(req.url).toBe(DESKTOP_TELEMETRY_BATCH_URL)
      expect(req.method).toBe('POST')
      expect(req.redirect).toBe('error')
      expect(typeof req.body).toBe('string')
      const batch = parseBatchEvents(req.body)
      sent.push(...batch)
      if (batch.some((e) => e.event === 'app_opened')) {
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
  return {
    sent,
    control,
    firstAppOpenedSent,
    getExtensionReads: () => extensionReads
  }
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

describe('backend telemetry host lifecycle and banner admission', () => {
  it('saves appOpenedLastLaunchId on a real flush, reuses the event id before persistence, and skips repeats after persistence', async () => {
    const { appOpenedEventIdForLaunch } = await import('../telemetry/client')
    const { installBackendTelemetry } = await import('./backend-telemetry-host')
    const expectedId = appOpenedEventIdForLaunch(LAUNCH_ID)

    // 1. First backend sends app_opened + 19 events so the real SDK flushes before stop and persists appOpenedLastLaunchId.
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
    for (let i = 0; i < 19; i++) {
      await ipc1.invoke(
        {
          channel: 'telemetry:track',
          senderId: 1,
          args: ['activity_bar_position_changed', { position: 'side' }]
        },
        new AbortController().signal
      )
    }
    await relay.firstAppOpenedSent
    await vi.waitFor(() => {
      expect(readSettings().telemetry?.appOpenedLastLaunchId).toBe(LAUNCH_ID)
    })
    for (const cleanup of cleanups1.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeIpc1()
    ipc1.dispose()

    const firstAppOpened = relay.sent.filter((e) => e.event === 'app_opened')
    expect(firstAppOpened).toHaveLength(1)
    expect(firstAppOpened[0]?.uuid).toBe(expectedId)
    expect(firstAppOpened[0]?.properties.session_id).toBe(LAUNCH_ID)
    expect(firstAppOpened[0]?.properties.desktop_core_owner).toBe('backend')

    // 2. Replacement backend starting without appOpenedLastLaunchId on disk reuses the exact same event id.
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

    const appOpenedAfterRestart = relay.sent.filter((e) => e.event === 'app_opened')
    expect(new Set(appOpenedAfterRestart.map((e) => e.uuid))).toEqual(new Set([expectedId]))
    const dashboardOpened = relay.sent.filter((e) => e.event === 'agent_dashboard_opened')
    expect(dashboardOpened).toHaveLength(1)
    expect(dashboardOpened[0]?.properties.session_id).toBe(LAUNCH_ID)
    expect(dashboardOpened[0]?.properties.desktop_core_owner).toBe('backend_restarted')

    // 3. Replacement backend reusing the real persisted store from step 1 does not send app_opened again.
    const countBeforePersistedRestart = relay.sent.filter((e) => e.event === 'app_opened').length
    const cleanups3: BackendServiceCleanup[] = []
    const host3 = installBackendTelemetry({
      config: {
        desktopLaunchId: LAUNCH_ID,
        backendRestarted: true
      },
      store,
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

  it('asks main for installed browser extensions only when sharing is on, eligible, and unsaved', async () => {
    const { installBackendTelemetry } = await import('./backend-telemetry-host')

    // 1. Declined user: zero extension reads.
    const declined = makeStore({ optedIn: false }, { browserExtensionsEnabled: true })
    const declinedRelay = makeRelayCollector({ hasExtensions: true })
    const cleanupsDeclined: BackendServiceCleanup[] = []
    const hostDeclined = installBackendTelemetry({
      config: { desktopLaunchId: LAUNCH_ID, backendRestarted: false },
      store: declined.store,
      control: declinedRelay.control,
      registerCleanup: (fn) => cleanupsDeclined.push(fn)
    })
    const ipcDeclined = createBackendCoreIpcHost()
    const disposeDeclined = hostDeclined.registerIpcHandlers(ipcDeclined.registrar)
    await expect(
      ipcDeclined.invoke(
        { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
        new AbortController().signal
      )
    ).resolves.toEqual({ status: 'not_enrolled' })
    expect(declinedRelay.getExtensionReads()).toBe(0)
    for (const cleanup of cleanupsDeclined.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeDeclined()
    ipcDeclined.dispose()

    // 2. Eligible user with no saved assignment: concurrent calls share one main lookup, then saved skips reads.
    const eligible = makeStore({ optedIn: true }, { browserExtensionsEnabled: true })
    const eligibleRelay = makeRelayCollector({ hasExtensions: true })
    const cleanupsEligible: BackendServiceCleanup[] = []
    const hostEligible = installBackendTelemetry({
      config: { desktopLaunchId: LAUNCH_ID, backendRestarted: false },
      store: eligible.store,
      control: eligibleRelay.control,
      registerCleanup: (fn) => cleanupsEligible.push(fn)
    })
    const ipcEligible = createBackendCoreIpcHost()
    const disposeEligible = hostEligible.registerIpcHandlers(ipcEligible.registrar)
    const [firstReply, secondReply] = await Promise.all([
      ipcEligible.invoke(
        { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
        new AbortController().signal
      ),
      ipcEligible.invoke(
        { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 2, args: [] },
        new AbortController().signal
      )
    ])
    expect(firstReply).toEqual(secondReply)
    expect(firstReply).toMatchObject({ status: 'active' })
    expect(eligibleRelay.getExtensionReads()).toBe(1)
    expect(eligible.readSettings().telemetry?.browserExtensionsBanner?.hadExtensions).toBe(true)

    // Repeat request after assignment is saved performs zero extension reads.
    await expect(
      ipcEligible.invoke(
        { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
        new AbortController().signal
      )
    ).resolves.toEqual(firstReply)
    expect(eligibleRelay.getExtensionReads()).toBe(1)

    for (const cleanup of cleanupsEligible.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeEligible()
    ipcEligible.dispose()

    // 3. Sharing turned off while main's lookup is in flight: re-checks before saving and writes nothing.
    const lookupGate = Promise.withResolvers<boolean>()
    const revoked = makeStore({ optedIn: true }, { browserExtensionsEnabled: true })
    const revokedRelay = makeRelayCollector({ hasExtensions: () => lookupGate.promise })
    const cleanupsRevoked: BackendServiceCleanup[] = []
    const hostRevoked = installBackendTelemetry({
      config: { desktopLaunchId: LAUNCH_ID, backendRestarted: false },
      store: revoked.store,
      control: revokedRelay.control,
      registerCleanup: (fn) => cleanupsRevoked.push(fn)
    })
    const ipcRevoked = createBackendCoreIpcHost()
    const disposeRevoked = hostRevoked.registerIpcHandlers(ipcRevoked.registrar)
    const pendingAssign = ipcRevoked.invoke(
      { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
      new AbortController().signal
    )
    await vi.waitFor(() => expect(revokedRelay.getExtensionReads()).toBe(1))
    revoked.store.updateSettings({
      telemetry: { ...revoked.readSettings().telemetry!, optedIn: false }
    })
    lookupGate.resolve(true)
    await expect(pendingAssign).resolves.toEqual({ status: 'not_enrolled' })
    expect(revoked.readSettings().telemetry?.browserExtensionsBanner).toBeUndefined()
    for (const cleanup of cleanupsRevoked.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeRevoked()
    ipcRevoked.dispose()
  })

  it('keeps normal-mode banner extension sampling and assignment save synchronous with no intervening microtask', async () => {
    const { initTelemetry } = await import('../telemetry/client')
    const { registerTelemetryHandlers } = await import('../telemetry/telemetry-ipc-handlers')
    const events: string[] = []
    const { store } = makeStore(
      { optedIn: true },
      {
        browserExtensionsEnabled: true,
        onUpdateSettings: (patch) => {
          if (
            patch.telemetry?.browserExtensionsBanner &&
            !patch.telemetry.browserExtensionsBanner.reported
          ) {
            events.push('save')
          }
        }
      }
    )
    initTelemetry(store, () => {})
    const ipc = createBackendCoreIpcHost()
    registerTelemetryHandlers(store, {
      registrar: ipc.registrar,
      loadHasInstalledBrowserExtensions: async () => () => {
        events.push('read')
        queueMicrotask(() => events.push('microtask_after_read'))
        return true
      }
    })
    const reply = await ipc.invoke(
      { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
      new AbortController().signal
    )
    ipc.dispose()
    expect(reply).toMatchObject({ status: 'active' })
    expect(events.slice(0, 3)).toEqual(['read', 'save', 'microtask_after_read'])
  })
})
