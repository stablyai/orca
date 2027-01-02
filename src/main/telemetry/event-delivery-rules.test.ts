// Guards PR 3 delivery-rule enforcement: single maxPerDay + restart persistence + UTC rollover pruning, daily summary-only counting without raw wire events, and grandfathered/backend/serve/forwarder/opt-out isolation.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { Store } from '../persistence/loading-store/store'
import type { InitTelemetryOptions } from './client'

const captured: { event: string; properties: Record<string, unknown> }[] = []

class FakePostHog {
  optedOut = false
  private listeners = new Set<(p: unknown) => void>()
  optOut = () => Promise.resolve().then(() => void (this.optedOut = true))
  optIn = () => Promise.resolve().then(() => void (this.optedOut = false))
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
  capture(msg: { event: string; properties: Record<string, unknown> }): void {
    if (!this.optedOut) {
      captured.push(msg)
      this.listeners.forEach((l) => l(msg))
    }
  }
  on(ev: string, l: (p: unknown) => void): () => void {
    if (ev === 'capture') {
      this.listeners.add(l)
    }
    return () => this.listeners.delete(l)
  }
}

vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))
vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.9.0' }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

const INSTALL_ID = '11111111-1111-4111-8111-111111111111'
const DAY1_NOON = Date.UTC(2026, 11, 20, 12, 0)
const DAY2_EARLY = Date.UTC(2026, 11, 21, 0, 5)
const D1 = utcDayIndex(DAY1_NOON)
const D2 = utcDayIndex(DAY2_EARLY)

function makeStore(
  optedIn = true,
  patch?: Partial<NonNullable<GlobalSettings['telemetry']>>,
  opts?: { throwUpdate?: () => boolean }
): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp/orca-delivery-rules-test'),
    telemetry: {
      optedIn,
      installId: INSTALL_ID,
      existedBeforeTelemetryRelease: false,
      sharingWasOff: false,
      ...patch
    }
  }
  const apply = (updates: Partial<GlobalSettings>) => {
    if (opts?.throwUpdate?.()) {
      throw new Error('disk full')
    }
    settings = {
      ...settings,
      ...updates,
      telemetry: updates.telemetry
        ? { ...settings.telemetry, ...updates.telemetry }
        : settings.telemetry
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for Store methods touched by telemetry client and daily reporter.
  return {
    getSettings: () => settings,
    getActivityBarPosition: () => 'left',
    updateSettings: (updates: Partial<GlobalSettings>) => apply(updates),
    updateSettingsAndFlush: async (
      updates: Partial<GlobalSettings>,
      options?: {
        shouldUpdate?: (current: GlobalSettings) => boolean
        deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings>
      }
    ) => {
      if (options?.shouldUpdate && !options.shouldUpdate(settings)) {
        return
      }
      apply(options?.deriveUpdates ? options.deriveUpdates(settings) : updates)
    }
  } as unknown as Store
}

async function startClient(store: Store, options?: InitTelemetryOptions) {
  const client = await import('./client')
  client.initTelemetry(store, (start) => start(), options)
  await Promise.resolve()
  await Promise.resolve()
  return client
}

describe('event delivery rules runtime enforcement', () => {
  const prevIdentity: unknown = Reflect.get(globalThis, 'ORCA_BUILD_IDENTITY')
  const prevKey: unknown = Reflect.get(globalThis, 'ORCA_POSTHOG_WRITE_KEY')
  const savedEnv: Record<string, string | undefined> = {}
  const envKeys = ['CI', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']

  beforeEach(async () => {
    captured.length = 0
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', 'stable')
    Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    const lock = await import('../startup/profile-startup/desktop-profile-instance-lock')
    lock.setDesktopProfileTelemetryOwner('/tmp/orca-delivery-rules-test')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    const sampling = await import('./event-sampling')
    sampling._setEventDeliveryRulesForTests(null)
    const client = await import('./client')
    client.setMainTelemetryForwarder(null)
    await client.shutdownTelemetry()
    const lock = await import('../startup/profile-startup/desktop-profile-instance-lock')
    lock.setDesktopProfileTelemetryOwner(null)
    Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', prevIdentity)
    Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', prevKey)
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
  })

  it('reports a detected Cursor terminal quota once with no private fields', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const client = await startClient(makeStore())
    const { AutomaticSwitchLimitReachedDeduper } =
      await import('./automatic-account-switch-limit-telemetry')
    const { noteDisabledOrRemoteTerminalLimit } =
      await import('../runtime/terminal/recovery/terminal-usage-limit-detect')
    const { validate } = await import('./validator')
    const now = Date.UTC(2026, 11, 8, 18)
    const row: AgentStatusIpcPayload = {
      agentType: 'cursor',
      state: 'done',
      prompt: '',
      paneKey: 'tab-1:leaf-1',
      connectionId: null,
      receivedAt: now,
      stateStartedAt: now,
      lastAssistantMessage: 'Weekly usage limit reached. It resets in 1 day.',
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: now }
    }
    const deduper = new AutomaticSwitchLimitReachedDeduper()
    noteDisabledOrRemoteTerminalLimit(deduper, row, now, now, true, false, false)
    noteDisabledOrRemoteTerminalLimit(deduper, row, now, now, true, false, false)
    await client.shutdownTelemetry()
    const hits = captured.filter(({ event }) => event === 'automatic_account_switch_limit_reached')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.properties).toMatchObject({
      provider: 'cursor',
      surface: 'terminal',
      runtime: 'local',
      automatic_switching_enabled: false
    })
    expect(hits[0]?.properties).not.toHaveProperty('message')
    expect(
      validate('automatic_account_switch_attempt', {
        provider: 'cursor',
        surface: 'terminal',
        outcome: 'moved',
        onward: false,
        hop: 0,
        runtime: 'local'
      }).ok
    ).toBe(false)
  })

  it('enforces single maxPerDay across accepts, rejections, restarts, store errors, and UTC rollover', async () => {
    const sampling = await import('./event-sampling')
    sampling._setEventDeliveryRulesForTests({
      app_starred_orca: { mode: 'single', maxPerDay: 2 },
      native_chat_toggled: { mode: 'single', maxPerDay: 1 }
    })

    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const toggleProps = { from_mode: 'terminal', to_mode: 'chat', agent_kind: 'codex' } as const

    // Opted out: rejected send does not burn budget or persist counts.
    const optedOutStore = makeStore(false)
    const optedOutClient = await startClient(optedOutStore)
    expect(optedOutClient.track('app_starred_orca', { source: 'settings' })).toBe(false)
    expect(optedOutStore.getSettings().telemetry?.eventDeliverySingleCounts).toBeUndefined()
    expect(captured).toHaveLength(0)
    await optedOutClient.shutdownTelemetry()

    // Opted in: invalid payload does not burn budget; valid sends stop after maxPerDay.
    const store = makeStore(true)
    const client = await startClient(store)
    expect(
      client.track('app_starred_orca', {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentional invalid enum to verify rejected sends do not burn budget.
        source: 'bogus' as 'settings'
      })
    ).toBe(false)
    expect(store.getSettings().telemetry?.eventDeliverySingleCounts).toBeUndefined()

    expect(client.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(client.track('native_chat_toggled', toggleProps)).toBe(true)
    expect(client.track('native_chat_toggled', toggleProps)).toBe(false)
    expect(store.getSettings().telemetry?.eventDeliverySingleCounts).toEqual({
      app_starred_orca: { day: D1, count: 1 },
      native_chat_toggled: { day: D1, count: 1 }
    })

    // Restart on same UTC day: seeded from saved counts; 1 remaining for app_starred_orca, 0 for native_chat_toggled.
    await client.shutdownTelemetry()
    const restarted = await startClient(store)
    expect(restarted.track('native_chat_toggled', toggleProps)).toBe(false)
    expect(restarted.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(restarted.track('app_starred_orca', { source: 'settings' })).toBe(false)
    expect(captured.filter((m) => m.event === 'app_starred_orca')).toHaveLength(2)
    expect(captured.find((m) => m.event === 'app_starred_orca')?.properties.sample_rate).toBe(
      undefined
    )
    expect(store.getSettings().telemetry?.eventDeliverySingleCounts).toEqual({
      app_starred_orca: { day: D1, count: 2 },
      native_chat_toggled: { day: D1, count: 1 }
    })

    // UTC midnight rollover: resets budget and prunes stale Day 1 entries on write.
    now = DAY2_EARLY
    expect(restarted.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(restarted.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(restarted.track('app_starred_orca', { source: 'settings' })).toBe(false)
    expect(store.getSettings().telemetry?.eventDeliverySingleCounts).toEqual({
      app_starred_orca: { day: D2, count: 2 }
    })
    await restarted.shutdownTelemetry()

    // In-memory run ceiling still holds even if settings persistence throws.
    const failingStore = makeStore(true, undefined, { throwUpdate: () => true })
    const failingClient = await startClient(failingStore)
    expect(failingClient.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(failingClient.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(failingClient.track('app_starred_orca', { source: 'settings' })).toBe(false)
  })

  it('routes daily delivery rules to the registered summary counter without emitting raw wire events', async () => {
    const sampling = await import('./event-sampling')
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')
    sampling._setEventDeliveryRulesForTests({
      app_starred_orca: { mode: 'daily', counter: 'workspaces_created' }
    })

    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    // Opted out: ignored and not counted.
    const optedOutStore = makeStore(false)
    const optedOutClient = await startClient(optedOutStore)
    expect(optedOutClient.track('app_starred_orca', { source: 'settings' })).toBe(false)
    expect(captured).toHaveLength(0)
    await optedOutClient.shutdownTelemetry()

    // Opted in: invalid payload dropped; valid payloads increment counter only.
    const store = makeStore(true)
    const client = await startClient(store)
    expect(
      client.track('app_starred_orca', {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentional invalid enum to verify schema validation runs before daily counter increment.
        source: 'bogus' as 'settings'
      })
    ).toBe(false)
    expect(client.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(client.track('app_starred_orca', { source: 'settings' })).toBe(true)
    expect(captured).toHaveLength(0)

    // Next UTC day: usage_daily emits the accumulated summary counter.
    now = DAY2_EARLY
    const report = createDailyUsageReporter(store)
    await report()
    const daily = captured.filter((m) => m.event === 'usage_daily')
    expect(daily).toHaveLength(1)
    expect(daily[0].properties).toMatchObject({
      usage_day: '2026-12-20',
      workspaces_created: 2
    })
    expect(captured.filter((m) => m.event === 'app_starred_orca')).toHaveLength(0)
  })

  it('leaves grandfathered keys, backend owners, serve mode, forwarders, opt-out, and app_opened unchanged', async () => {
    const sampling = await import('./event-sampling')
    sampling._setEventDeliveryRulesForTests({
      app_starred_orca: { mode: 'single', maxPerDay: 1 },
      native_chat_toggled: { mode: 'daily', counter: 'workspaces_created' }
    })
    vi.spyOn(Date, 'now').mockReturnValue(DAY1_NOON)

    const toggleProps = { from_mode: 'terminal', to_mode: 'chat', agent_kind: 'codex' } as const

    // Grandfathered key without a rule emits normally in ordinary desktop main.
    const normalStore = makeStore(true)
    const normalClient = await startClient(normalStore)
    expect(normalClient.track('feature_wall_opened', { source: 'help_menu' })).toBe(true)
    expect(normalClient.track('feature_wall_opened', { source: 'help_menu' })).toBe(true)
    expect(captured.filter((m) => m.event === 'feature_wall_opened')).toHaveLength(2)

    // Immediate app_opened and opt-out event stay unchanged.
    normalClient.trackAppOpenedOnce()
    await vi.waitFor(() => {
      expect(captured.filter((m) => m.event === 'app_opened')).toHaveLength(1)
    })
    await normalClient.setOptIn('settings', false)
    expect(captured.filter((m) => m.event === 'telemetry_opted_out')).toHaveLength(1)
    await normalClient.shutdownTelemetry()

    // Backend owners and serve mode bypass delivery-rule enforcement completely.
    for (const initOptions of [
      { desktopCoreOwner: 'backend' as const },
      { desktopCoreOwner: 'backend_restarted' as const },
      { isServeMode: true }
    ]) {
      captured.length = 0
      const modeStore = makeStore(true)
      const modeClient = await startClient(modeStore, initOptions)
      expect(modeClient.track('app_starred_orca', { source: 'settings' })).toBe(true)
      expect(modeClient.track('app_starred_orca', { source: 'settings' })).toBe(true)
      expect(modeClient.track('native_chat_toggled', toggleProps)).toBe(true)
      expect(captured.filter((m) => m.event === 'app_starred_orca')).toHaveLength(2)
      expect(captured.filter((m) => m.event === 'native_chat_toggled')).toHaveLength(1)
      expect(modeStore.getSettings().telemetry?.eventDeliverySingleCounts).toBeUndefined()
      await modeClient.shutdownTelemetry()
    }

    // Forwarder path in backend mode stays unchanged.
    const client = await import('./client')
    client._setStoreForTests(null)
    const forwarded: string[] = []
    client.setMainTelemetryForwarder(async (name) => {
      forwarded.push(name)
      return true
    })
    await expect(client.trackAndConfirm('app_starred_orca', { source: 'settings' })).resolves.toBe(
      true
    )
    expect(forwarded).toEqual(['app_starred_orca'])
  })
})
