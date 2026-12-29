import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
  DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD
} from '#shared/backend/backend-telemetry-ipc-channels'
import {
  DESKTOP_TELEMETRY_BATCH_URL,
  DESKTOP_TELEMETRY_HTTP_FETCH_METHOD,
  DesktopTelemetryHttpFetchParamsSchema
} from '#shared/backend/desktop-http-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { AUTOMATION_RUNS_COUNT_KEYS } from '#shared/telemetry/orchestration-outcome-fields'
import type { Store } from '../persistence/loading-store/store'
import {
  type OrchestrationReaderClient,
  orchestrationReader
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  createBackendProfileTelemetryOwnerSync,
  isDesktopProfileTelemetryOwner,
  setDesktopProfileTelemetryOwner
} from '../startup/profile-startup/desktop-profile-instance-lock'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendTelemetryHost } from './backend-telemetry-host'
import type { BackendServiceCleanup } from './service-composition'

type SentEvent = { event: string; uuid?: string; properties: Record<string, unknown> }

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', getAppPath: () => '/tmp/orca-test-app' }),
  hasAppEnvironment: () => true
}))

const LAUNCH_ID = '22222222-2222-4222-8222-222222222222'
const INSTALL_ID = '11111111-1111-4111-8111-111111111111'

function makeStore(
  initial?: Partial<GlobalSettings['telemetry']>,
  overrides?: {
    browserExtensionsEnabled?: boolean
    onUpdate?: (patch: Partial<GlobalSettings>) => void
  }
) {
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
    getProfileStorageDirectory: () => '/tmp/orca-test-profile',
    getSettings: () => settings,
    getUI: () => ({ contextualToursSeenIds: [], featureInteractions: {} }),
    updateSettings: (patch: Partial<GlobalSettings>) => {
      overrides?.onUpdate?.(patch)
      settings = {
        ...settings,
        ...patch,
        ...(patch.telemetry ? { telemetry: { ...settings.telemetry, ...patch.telemetry } } : {})
      }
      return settings
    },
    updateSettingsAndFlush: async (
      patch: Partial<GlobalSettings>,
      opts?: {
        shouldUpdate?: (cur: GlobalSettings) => boolean
        deriveUpdates?: (cur: GlobalSettings) => Partial<GlobalSettings>
      }
    ) => {
      if (opts?.shouldUpdate && !opts.shouldUpdate(settings)) {
        return settings
      }
      const next = opts?.deriveUpdates ? opts.deriveUpdates(settings) : patch
      return stub.updateSettings(next)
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

function makeRelay(hasExtensions?: boolean | (() => Promise<boolean>)) {
  const sent: SentEvent[] = []
  let extensionReads = 0
  const firstAppOpened = Promise.withResolvers<void>()
  const control = {
    call: vi.fn(async (method: string, params: unknown) => {
      if (method === DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD) {
        extensionReads += 1
        return typeof hasExtensions === 'function'
          ? await hasExtensions()
          : (hasExtensions ?? false)
      }
      expect(method).toBe(DESKTOP_TELEMETRY_HTTP_FETCH_METHOD)
      const req = DesktopTelemetryHttpFetchParamsSchema.parse(params)
      expect(req.url).toBe(DESKTOP_TELEMETRY_BATCH_URL)
      const batch = parseBatchEvents(req.body)
      sent.push(...batch)
      if (batch.some((e) => e.event === 'app_opened')) {
        firstAppOpened.resolve()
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
    firstAppOpened: firstAppOpened.promise,
    getExtensionReads: () => extensionReads
  }
}

async function withHost(
  opts: {
    store: Store
    backendRestarted: boolean
    control: { call: (m: string, p: unknown) => Promise<unknown> }
  },
  run: (
    ipc: ReturnType<typeof createBackendCoreIpcHost>,
    telemetry: BackendTelemetryHost
  ) => Promise<void>
) {
  const { installBackendTelemetry } = await import('./backend-telemetry-host')
  const { registerBackendTelemetryIpcHandlers } =
    await import('./backend-telemetry-ipc-registration')
  const cleanups: BackendServiceCleanup[] = []
  const telemetry = installBackendTelemetry({
    config: {
      desktopLaunchId: LAUNCH_ID,
      animationOffloadState: 'active',
      backendRestarted: opts.backendRestarted,
      paths: { userData: '/tmp/orca-test-profile' }
    },
    store: opts.store,
    control: opts.control,
    registerCleanup: (fn) => cleanups.push(fn)
  })
  const ipc = createBackendCoreIpcHost()
  const disposeIpc = registerBackendTelemetryIpcHandlers({
    store: opts.store,
    registrar: ipc.registrar,
    telemetry
  })
  try {
    await run(ipc, telemetry)
  } finally {
    for (const cleanup of cleanups.toReversed()) {
      await cleanup({ failed: false })
    }
    disposeIpc()
    ipc.dispose()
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

describe('backend telemetry host', () => {
  it('saves appOpenedLastLaunchId on real flush, reuses id before persistence, suppresses repeats after, and stays silent with consent off', async () => {
    const { appOpenedEventIdForLaunch } = await import('../telemetry/client')
    const expectedId = appOpenedEventIdForLaunch(LAUNCH_ID)
    const { store, readSettings } = makeStore()
    const relay = makeRelay()
    const signal = new AbortController().signal

    // 1. Real 20-event flush persists appOpenedLastLaunchId before stop.
    await withHost({ store, backendRestarted: false, control: relay.control }, async (ipc) => {
      ipc.notify({
        channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
        senderId: 0,
        args: []
      })
      for (let i = 0; i < 19; i++) {
        await ipc.invoke(
          {
            channel: 'telemetry:track',
            senderId: 1,
            args: ['activity_bar_position_changed', { position: 'side' }]
          },
          signal
        )
      }
      await relay.firstAppOpened
      await vi.waitFor(() =>
        expect(readSettings().telemetry?.appOpenedLastLaunchId).toBe(LAUNCH_ID)
      )
    })
    expect(relay.sent.filter((e) => e.event === 'app_opened')).toMatchObject([
      {
        uuid: expectedId,
        properties: {
          session_id: LAUNCH_ID,
          desktop_core_owner: 'backend',
          animation_offload: 'active'
        }
      }
    ])

    // 2. Unpersisted replacement reuses the exact same event id and marks backend_restarted.
    await withHost(
      { store: makeStore().store, backendRestarted: true, control: relay.control },
      async (ipc) => {
        ipc.notify({
          channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
          senderId: 0,
          args: []
        })
        expect(
          await ipc.invoke(
            {
              channel: 'telemetry:track',
              senderId: 1,
              args: ['agent_dashboard_opened', { surface: 'in_window' }]
            },
            signal
          )
        ).toBe(true)
      }
    )
    expect(new Set(relay.sent.filter((e) => e.event === 'app_opened').map((e) => e.uuid))).toEqual(
      new Set([expectedId])
    )
    expect(relay.sent.filter((e) => e.event === 'agent_dashboard_opened')).toMatchObject([
      { properties: { session_id: LAUNCH_ID, desktop_core_owner: 'backend_restarted' } }
    ])

    // 3. Replacement reusing real persisted store sends no repeat app_opened.
    const countBefore = relay.sent.filter((e) => e.event === 'app_opened').length
    await withHost({ store, backendRestarted: true, control: relay.control }, async (ipc) => {
      ipc.notify({
        channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
        senderId: 0,
        args: []
      })
    })
    expect(relay.sent.filter((e) => e.event === 'app_opened')).toHaveLength(countBefore)

    // 4. Consent off emits zero events and performs zero extension reads.
    const offRelay = makeRelay(true)
    await withHost(
      {
        store: makeStore({ optedIn: false }, { browserExtensionsEnabled: true }).store,
        backendRestarted: false,
        control: offRelay.control
      },
      async (ipc) => {
        ipc.notify({
          channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
          senderId: 0,
          args: []
        })
        expect(
          await ipc.invoke(
            {
              channel: 'telemetry:track',
              senderId: 1,
              args: ['agent_dashboard_opened', { surface: 'in_window' }]
            },
            signal
          )
        ).toBe(false)
        expect(
          await ipc.invoke(
            { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
            signal
          )
        ).toEqual({ status: 'not_enrolled' })
      }
    )
    expect(offRelay.sent).toHaveLength(0)
    expect(offRelay.getExtensionReads()).toBe(0)
  })

  it('re-checks banner eligibility after async main lookup and keeps normal-mode sampling synchronous', async () => {
    const { initTelemetry } = await import('../telemetry/client')
    const { registerTelemetryHandlers } = await import('../ipc/telemetry')
    const signal = new AbortController().signal

    // Sharing turned off while main lookup is in flight writes nothing.
    const gate = Promise.withResolvers<boolean>()
    const revoked = makeStore({ optedIn: true }, { browserExtensionsEnabled: true })
    const relay = makeRelay(() => gate.promise)
    await withHost(
      { store: revoked.store, backendRestarted: false, control: relay.control },
      async (ipc) => {
        const pending = ipc.invoke(
          { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
          signal
        )
        await vi.waitFor(() => expect(relay.getExtensionReads()).toBe(1))
        revoked.store.updateSettings({
          telemetry: { ...revoked.readSettings().telemetry!, optedIn: false }
        })
        gate.resolve(true)
        expect(await pending).toEqual({ status: 'not_enrolled' })
        expect(revoked.readSettings().telemetry?.browserExtensionsBanner).toBeUndefined()
      }
    )

    // Normal mode keeps read -> save synchronous with no intervening microtask.
    const order: string[] = []
    const normal = makeStore(
      { optedIn: true },
      {
        browserExtensionsEnabled: true,
        onUpdate: (p) => {
          if (
            p.telemetry?.browserExtensionsBanner &&
            !p.telemetry.browserExtensionsBanner.reported
          ) {
            order.push('save')
          }
        }
      }
    )
    initTelemetry(normal.store, () => {})
    const ipc = createBackendCoreIpcHost()
    registerTelemetryHandlers(normal.store, {
      registrar: ipc.registrar,
      loadHasInstalledBrowserExtensions: async () => () => {
        order.push('read')
        queueMicrotask(() => order.push('microtask'))
        return true
      }
    })
    expect(
      await ipc.invoke(
        { channel: 'telemetry:assignBrowserExtensionsBanner', senderId: 1, args: [] },
        signal
      )
    ).toMatchObject({ status: 'active' })
    ipc.dispose()
    expect(order.slice(0, 3)).toEqual(['read', 'save', 'microtask'])
  })

  it('sends a daily outcome report once across a backend restart and clears owner state on stop', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01)
    const readFile = vi.spyOn(orchestrationReader(), 'readFile').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub serves only the automationRunsDailyOutcomes read under test.
      (async (_path: string, _read: string, args: unknown) => {
        const usageDay =
          typeof args === 'object' && args !== null && 'usageDay' in args
            ? String(args.usageDay)
            : '2026-12-27'
        return {
          empty: false,
          payload: {
            usage_day: usageDay,
            ...Object.fromEntries(AUTOMATION_RUNS_COUNT_KEYS.map((k) => [k, 0])),
            chat_completed: 1
          }
        }
      }) as typeof OrchestrationReaderClient.prototype.readFile
    )
    const { store, readSettings } = makeStore({
      sharingWasOff: false,
      sharingResumedDay: '2026-01-01'
    })
    const relay = makeRelay()

    await withHost(
      {
        store,
        backendRestarted: false,
        control: relay.control
      },
      async (ipc, telemetry) => {
        expect(isDesktopProfileTelemetryOwner()).toBe(false)
        await telemetry.onAutomationTelemetryTick()
        expect(readFile).toHaveBeenCalledTimes(0)
        ipc.notify({
          channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
          senderId: 0,
          args: [true]
        })
        expect(isDesktopProfileTelemetryOwner()).toBe(true)
        await vi.waitFor(() =>
          expect(readSettings().telemetry?.automationRunsOutcomesDay).toBeTypeOf('number')
        )
      }
    )
    expect(isDesktopProfileTelemetryOwner()).toBe(false)
    expect(readSettings().telemetry?.automationRunsOutcomesDay).toBeTypeOf('number')
    expect(relay.sent.filter((e) => e.event === 'automation_runs_daily')).toMatchObject([
      { properties: { session_id: LAUNCH_ID, desktop_core_owner: 'backend', chat_completed: 1 } }
    ])

    await withHost(
      { store, backendRestarted: true, control: relay.control },
      async (ipc, telemetry) => {
        ipc.notify({
          channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
          senderId: 0,
          args: [true]
        })
        await telemetry.onAutomationTelemetryTick()
      }
    )
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(relay.sent.filter((e) => e.event === 'automation_runs_daily')).toHaveLength(1)
  })

  it('latches browser_extension_used only on real backend admission and retries after refusal or disconnect', async () => {
    const { setMainTelemetryForwarder, _setStoreForTests } = await import('../telemetry/client')
    const { initBrowserExtensionsBanner, recordBrowserExtensionUsed } =
      await import('../telemetry/browser-extensions-banner')
    const signal = new AbortController().signal
    const { store } = makeStore({ optedIn: false })
    const relay = makeRelay()
    // Reset banner module session state before simulating main's forwarded clicks.
    initBrowserExtensionsBanner(store)

    let activeIpc: ReturnType<typeof createBackendCoreIpcHost> | null = null
    let failForward = false
    let invokeCount = 0
    const forwarder = (name: string, props: Readonly<Record<string, unknown>>) => {
      invokeCount += 1
      if (failForward || !activeIpc) {
        return Promise.resolve(false)
      }
      return activeIpc
        .invoke(
          { channel: BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL, senderId: 0, args: [name, props] },
          signal
        )
        .then(
          (ok) => ok === true,
          () => false
        )
    }

    let lastForward: Promise<boolean> = Promise.resolve(false)
    const runClickAsMain = async (count = 1) => {
      // Simulate Electron main (no local storeRef, mainTelemetryForwarder active) during the click.
      _setStoreForTests(null)
      setMainTelemetryForwarder((name, props) => {
        // Restore backend storeRef before invoking backend handler in this single-process test.
        _setStoreForTests(store)
        lastForward = forwarder(name, props)
        return lastForward
      })
      try {
        for (let i = 0; i < count; i += 1) {
          recordBrowserExtensionUsed()
        }
        await new Promise((r) => setImmediate(r))
        await lastForward
        await Promise.resolve()
      } finally {
        setMainTelemetryForwarder(null)
        _setStoreForTests(store)
      }
    }

    await withHost({ store, backendRestarted: false, control: relay.control }, async (ipc) => {
      activeIpc = ipc
      // 1. Click while opted out: backend refuses, main must not latch.
      await runClickAsMain()
      expect(invokeCount).toBe(1)

      // 2. Enable sharing: opted-out click must not replay on its own.
      await ipc.invoke({ channel: 'telemetry:setOptIn', senderId: 1, args: [true] }, signal)
      expect(invokeCount).toBe(1)

      // 3. Click during replacement disconnect: rejected forward must not latch.
      failForward = true
      await runClickAsMain()
      expect(invokeCount).toBe(2)

      // 4. Concurrent clicks once connected: coalesced into one admitted call, then latched.
      failForward = false
      await runClickAsMain(2)
      expect(invokeCount).toBe(3)

      // 5. Repeat click in same launch must not send again.
      await runClickAsMain()
      expect(invokeCount).toBe(3)
    })

    // 6. Replacement backend in the same launch keeps the one-per-launch latch.
    await withHost({ store, backendRestarted: true, control: relay.control }, async (ipc) => {
      activeIpc = ipc
      await runClickAsMain()
      expect(invokeCount).toBe(3)
    })

    expect(relay.sent.filter((e) => e.event === 'browser_extension_used')).toHaveLength(1)
  })

  it('orders profile ownership grant and revocation over one pipe across startup and live lock loss', async () => {
    const makeMainLock = () => {
      let owned = true
      const listeners = new Set<() => void>()
      return {
        isOwner: () => owned,
        onOwnerLost: (listener: () => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        lose: () => {
          if (!owned) {
            return
          }
          owned = false
          for (const listener of listeners) {
            listener()
          }
        }
      }
    }

    const runStartupProbe = async (loseBeforeReady: boolean) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.99)
      const order: string[] = []
      const ready = Promise.withResolvers<void>()
      const pendingPipe: Promise<void>[] = []
      const mainLock = makeMainLock()
      const { store, readSettings } = makeStore(
        { sharingWasOff: false, sharingResumedDay: '2026-01-01' },
        {
          onUpdate: (patch) => {
            if (patch.telemetry?.automationRunsOutcomesDay !== undefined) {
              order.push('claim')
            }
          }
        }
      )
      await withHost(
        { store, backendRestarted: false, control: makeRelay().control },
        async (ipc, telemetry) => {
          const sync = createBackendProfileTelemetryOwnerSync((owned) => {
            pendingPipe.push(
              ready.promise.then(() => {
                order.push(owned ? 'granted' : 'revoked')
                ipc.notify({
                  channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
                  senderId: 0,
                  args: [owned]
                })
              })
            )
          }, mainLock)
          try {
            // Startup scheduler tick before ready does nothing; renderer sender cannot grant.
            ipc.notify({
              channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
              senderId: 1,
              args: [true]
            })
            await telemetry.onAutomationTelemetryTick()
            expect(order).toEqual([])
            if (loseBeforeReady) {
              mainLock.lose()
            }
            order.push('ready')
            ready.resolve()
            sync.onConnectionChanged(true, 'inc-1')
            await Promise.all(pendingPipe)
            await (loseBeforeReady
              ? telemetry.onAutomationTelemetryTick()
              : vi.waitFor(() => expect(order).toEqual(['ready', 'granted', 'claim'])))
          } finally {
            sync.dispose()
          }
        }
      )
      return { order, claimedDay: readSettings().telemetry?.automationRunsOutcomesDay }
    }

    // 1. Lock still held at ready -> ready, granted, claim.
    expect((await runStartupProbe(false)).order).toEqual(['ready', 'granted', 'claim'])
    // 2. Lock lost during startup before ready -> ready, zero claims before or after, zero revocations.
    expect(await runStartupProbe(true)).toEqual({ order: ['ready'], claimedDay: undefined })

    // 3. Lock lost after grant while read is in flight: one revocation stops queued claim and later ticks.
    {
      vi.spyOn(Math, 'random').mockReturnValue(0.01)
      const readGate = Promise.withResolvers<void>()
      const readFile = vi.spyOn(orchestrationReader(), 'readFile').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub serves only the automationRunsDailyOutcomes read under test.
        (async (_path: string, _read: string, args: unknown) => {
          await readGate.promise
          const usageDay =
            typeof args === 'object' && args !== null && 'usageDay' in args
              ? String(args.usageDay)
              : '2026-12-27'
          return {
            empty: false,
            payload: {
              usage_day: usageDay,
              ...Object.fromEntries(AUTOMATION_RUNS_COUNT_KEYS.map((k) => [k, 0])),
              chat_completed: 1
            }
          }
        }) as typeof OrchestrationReaderClient.prototype.readFile
      )
      const mainLock = makeMainLock()
      const sentMessages: boolean[] = []
      const { store, readSettings } = makeStore({
        sharingWasOff: false,
        sharingResumedDay: '2026-01-01'
      })
      const relay = makeRelay()
      try {
        await withHost(
          { store, backendRestarted: false, control: relay.control },
          async (ipc, telemetry) => {
            const sync = createBackendProfileTelemetryOwnerSync((owned) => {
              sentMessages.push(owned)
              ipc.notify({
                channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
                senderId: 0,
                args: [owned]
              })
            }, mainLock)
            try {
              sync.onConnectionChanged(true, 'inc-1')
              await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(1))
              // Renderer sender cannot revoke ownership.
              ipc.notify({
                channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
                senderId: 1,
                args: [false]
              })
              expect(isDesktopProfileTelemetryOwner()).toBe(true)

              mainLock.lose()
              expect(isDesktopProfileTelemetryOwner()).toBe(false)
              expect(sentMessages).toEqual([true, false])
              readGate.resolve()
              await Promise.resolve()
              await Promise.resolve()

              // Duplicate grant after revoke cannot re-enable ownership.
              ipc.notify({
                channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
                senderId: 0,
                args: [true]
              })
              expect(isDesktopProfileTelemetryOwner()).toBe(false)
              await telemetry.onAutomationTelemetryTick()
              expect(readFile).toHaveBeenCalledTimes(1)
              expect(readSettings().telemetry?.automationRunsOutcomesDay).toBeUndefined()
            } finally {
              sync.dispose()
            }
          }
        )
      } finally {
        setDesktopProfileTelemetryOwner(null)
      }
      expect(relay.sent.filter((e) => e.event === 'automation_runs_daily')).toHaveLength(0)
    }
  })
})
