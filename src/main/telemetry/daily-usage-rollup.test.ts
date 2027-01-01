// Guards PR 2 usage_daily regressions: pre-drop counting, restart/UTC rollover durability, dedup, opt-out/policy/ownership withdrawal, deferred-bot scheduling, rollback preservation, and corrupted pending entry recovery.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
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

const D1_STR = '2026-12-20'
const INSTALL_ID = '11111111-1111-4111-8111-111111111111'
const ALT_ID = '22222222-2222-4222-8222-222222222222'
const [MIN, DAY_MS, T0] = [60_000, 86_400_000, 1_700_000_000_000]
const DAY1_NOON = Date.UTC(2026, 11, 20, 12, 0)
const [D1, D2] = [utcDayIndex(DAY1_NOON), utcDayIndex(DAY1_NOON) + 1]
const DAY2_EARLY = Date.UTC(2026, 11, 21, 0, 5)
const DAY3_EARLY = DAY2_EARLY + DAY_MS
const DAY4_NOON = DAY1_NOON + 3 * DAY_MS
const WS = { source: 'sidebar', from_existing_branch: false } as const
const CHAT = { agent_kind: 'codex', runtime: 'local', client: 'desktop' } as const
const AGENT = {
  semantics_version: 2,
  backend: 'pty',
  agent_kind: 'codex',
  launch_source: 'shortcut',
  request_kind: 'new'
} as const

type Pending = NonNullable<NonNullable<GlobalSettings['telemetry']>['usageDailyPending']>['days']
const row = (d: number, w: number, x = {}) => ({ day: d, workspacesCreated: w, ...x })
const pendingPatch = (days: readonly unknown[], installId = INSTALL_ID) => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests include null entries to simulate corrupted JSON.
  usageDailyPending: { installId, days: days as unknown as Pending }
})
const pendingOf = (s: Store) => s.getSettings().telemetry?.usageDailyPending?.days
const claimedOf = (s: Store) => s.getSettings().telemetry?.usageDailyDay
const eventsOf = (e: string) => captured.filter((m) => m.event === e)
const sentUsage = () => eventsOf('usage_daily').map((m) => m.properties)
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const fail = (m: string): never => {
  throw new Error(m)
}

async function setupTeam(disableTelemetry = false) {
  const team = await import('../orca-profiles/cloud-auth/active-team-capabilities')
  const root = '/tmp/orca-daily-usage-team-policy-test'
  const id = { userId: 'u', cloudProfileId: 'c' }
  const profile = {
    id: 'p1',
    name: 'W',
    avatar: { kind: 'initials' as const, initials: 'W', color: 'neutral' as const },
    kind: 'cloud-linked' as const,
    createdAt: T0,
    updatedAt: T0,
    lastOpenedAt: T0,
    cloud: { ...id, email: 'a@b', activeOrgId: 'o', linkedAt: T0 }
  }
  const session = (disable: boolean) => ({
    accessToken: 't',
    refreshToken: 'r',
    expiresAt: T0 + 3_600_000,
    identity: id,
    organizations: [{ orgId: 'o', name: 'A', role: 'member' }],
    capabilities: {
      activeOrgId: 'o',
      orgName: 'A',
      orgSlug: 'a',
      tier: 'enterprise' as const,
      flags: { team_settings: true },
      teamPolicy: { orgIds: ['o'], disableTelemetry: disable },
      refreshedAt: T0
    }
  })
  team.initializeActiveTeamProfile(root, profile)(session(disableTelemetry))
  await Promise.resolve()
  return async (disable: boolean) => {
    team.observeActiveTeamSession(root, profile.id, session(disable))
    await Promise.resolve()
  }
}

function makeStore(
  patch?: Partial<NonNullable<GlobalSettings['telemetry']>>,
  opts?: {
    onFlush?: () => Promise<void> | void
    rejectFlush?: () => boolean
    throwUpdate?: () => boolean
    throwGet?: () => boolean
  }
): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      sharingWasOff: false,
      installId: INSTALL_ID,
      existedBeforeTelemetryRelease: false,
      ...patch
    }
  }
  const apply = (p: Partial<GlobalSettings>) =>
    (settings = {
      ...settings,
      ...p,
      telemetry: p.telemetry ? { ...settings.telemetry!, ...p.telemetry } : settings.telemetry
    })
  const stub = {
    getActivityBarPosition: () => 'side' as const,
    getSettings: () => (opts?.throwGet?.() ? fail('store unavailable') : settings),
    updateSettings: (p: Partial<GlobalSettings>) =>
      opts?.throwUpdate?.() ? fail('write failure') : apply(p),
    updateSettingsAndFlush: async (
      p: Partial<GlobalSettings>,
      o?: Parameters<Store['updateSettingsAndFlush']>[1]
    ) => {
      if (o?.shouldUpdate && !o.shouldUpdate(settings)) {
        return settings
      }
      const prev = settings
      const next = apply(o?.deriveUpdates ? o.deriveUpdates(settings) : p)
      await opts?.onFlush?.()
      await Promise.resolve()
      if (opts?.rejectFlush?.()) {
        settings = prev
        fail('disk flush failure')
      }
      return next
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements every Store method used by telemetry.
  return stub as unknown as Store
}

function makeFeatureOps() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordFeatureInteraction only touches ui and featureInteractionTelemetryBuckets.
  const state = { ui: {}, featureInteractionTelemetryBuckets: {} } as PersistedState
  return { state, scheduleSave: () => {}, notifyUIChanged: () => {}, getUI: () => state.ui }
}

let releaseOwnerLock: (() => void) | null = null

async function startTelemetry(
  store: Store,
  options?: InitTelemetryOptions & { deferStart?: boolean }
) {
  const [lock, client, postHogStart, reporters, rollup, features] = await Promise.all([
    import('../startup/profile-startup/desktop-profile-instance-lock'),
    import('./client'),
    import('./posthog-client-start'),
    import('./daily-outcome-reporters'),
    import('./daily-usage-rollup'),
    import('../persistence/applying-settings/feature-interaction-recording')
  ])
  lock.setDesktopProfileTelemetryOwner('/test-profile')
  releaseOwnerLock = () => lock.setDesktopProfileTelemetryOwner(null)
  const starts: (() => void)[] = []
  client.initTelemetry(store, (fn) => starts.push(fn), options)
  const startSdk = async () => {
    starts.splice(0).forEach((s) => s())
    for (let i = 0; i < 20 && postHogStart.isStartDeferred(); i += 1) {
      await Promise.resolve()
    }
    await Promise.resolve()
  }
  if (!options?.deferStart) {
    await startSdk()
  }
  const ws = () => client.track('workspace_created', WS)
  const report = () => reporters.createDailyUsageReporter(store)()
  return { lock, client, ...reporters, ...rollup, ...features, startSdk, ws, report }
}
type Deps = Awaited<ReturnType<typeof startTelemetry>>

async function withScheduler(
  store: Store,
  fn: (deps: Deps, stop: () => void, unrefCalls: () => number) => Promise<void>
) {
  const deps = await startTelemetry(store)
  let count = 0
  const real = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spy wraps setTimeout to observe unref() calls.
    ((cb: (...a: unknown[]) => void, ms?: number) => {
      const h = real(cb, ms)
      const u = h.unref?.bind(h)
      h.unref = () => {
        count += 1
        return u ? u() : h
      }
      return h
    }) as typeof globalThis.setTimeout
  )
  const stop = deps.startDailyUsageTelemetryScheduler(store)
  try {
    await fn(deps, stop, () => count)
    await deps.client.shutdownTelemetry()
  } finally {
    stop()
  }
}

describe('usage_daily rollup, reporter, and scheduler', () => {
  beforeEach(() => {
    vi.resetModules()
    captured.length = 0
    'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'
      .split(' ')
      .forEach((k) => vi.stubEnv(k, ''))
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_write_key')
  })

  afterEach(() => {
    releaseOwnerLock?.()
    releaseOwnerLock = null
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('counts sampled-out, burst-capped, mobile, and feature inputs, rotates at UTC midnight before tick, and blocks renderer spoofing', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    const store = makeStore()
    const { client, ws, createDailyUsageReporter, recordFeatureInteraction } =
      await startTelemetry(store)
    const [{ recordMobileViewOpened }, { registerTelemetryHandlers }, { validate }] =
      await Promise.all([
        import('./mobile-client-telemetry'),
        import('../ipc/telemetry'),
        import('./validator')
      ])
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    const registrar: IpcHandleRegistrar = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invokes telemetry:track handler directly.
      handle: (ch, fn) => void handlers.set(ch, fn as (...a: unknown[]) => unknown)
    }
    registerTelemetryHandlers(store, { registrar })
    const ok = (p: Record<string, unknown>) => validate('usage_daily', p).ok
    const ipc = handlers.get('telemetry:track')
    expect([
      ipc?.({}, 'usage_daily', { usage_day: D1_STR, workspaces_created: 1 }),
      ok({ usage_day: D1_STR }),
      ok({ usage_day: D1_STR, feature_interactions: { x: 1 } })
    ]).toEqual([false, false, false])
    // Daily-suppressed agent_started repeats, sampled-out chat sends, and burst-capped workspace_created still count.
    const cc = { ...AGENT, agent_kind: 'claude-code' as const }
    const ccResults = Array.from({ length: 31 }, () => client.track('agent_started', cc))
    expect(ccResults[0]).toBe(true)
    expect(ccResults.slice(1).every((r) => r === false)).toBe(true)
    const extra = {
      backend: 'structured',
      launch_source: 'native_chat',
      request_kind: 'followup'
    } as const
    expect(client.track('agent_started', { ...AGENT, ...extra })).toBe(true)
    expect(eventsOf('agent_started')).toHaveLength(2)
    const chat = () => client.track('native_chat_message_sent', CHAT)
    expect([chat(), chat(), chat(), chat()]).toEqual([true, false, false, false])
    Array.from({ length: 30 }, () => ws())
    expect(
      client.track('workspace_created', { source: 'command_palette', from_existing_branch: true })
    ).toBe(false)
    // Phone dedup (2 distinct + 1 dup -> 2) and pre-bucket feature totals (4th cmd-j still counts).
    const phone = { clientKind: 'mobile' as const, pairedDeviceId: 'phone-1' }
    const open = (surface: 'chat' | 'terminal', viewKey: string, a: string | null) =>
      recordMobileViewOpened(phone, { surface, viewKey, agent: () => a, now: new Date(now) })
    open('chat', 'chat:1', 'codex')
    open('chat', 'chat:1', 'codex')
    open('terminal', 'term:2', null)
    const feat = makeFeatureOps()
    for (const id of ['cmd-j', 'cmd-j', 'cmd-j', 'cmd-j', 'browser'] as const) {
      recordFeatureInteraction(feat, id)
    }
    expect(eventsOf('feature_interaction_usage_bucket_reached')).toHaveLength(4)
    // Cross UTC midnight before any tick; Day 2 activity stays in Day 2.
    now = DAY2_EARLY
    ws()
    recordFeatureInteraction(feat, 'tasks')
    const reportUsage = createDailyUsageReporter(store)
    await reportUsage()
    await reportUsage()
    expect(claimedOf(store)).toBe(D1)
    expect(sentUsage()).toMatchObject([
      {
        usage_day: D1_STR,
        agent_starts_total: 32,
        agent_started_kind_claude_code: 31,
        agent_started_kind_codex: 1,
        native_chat_messages: 4,
        workspaces_created: 31,
        mobile_sessions_opened: 2,
        feature_interactions: { 'cmd-j': 4, browser: 1 }
      }
    ])
    now = DAY2_EARLY + DAY_MS
    await reportUsage()
    expect(sentUsage()).toMatchObject([
      { usage_day: D1_STR },
      { usage_day: '2026-12-21', workspaces_created: 1, feature_interactions: { tasks: 1 } }
    ])
    await client.shutdownTelemetry()
  })

  it('checkpoints on 5-minute cadence and shutdown, restores across restart without duplicates, skips older days, and rejects stale identity', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const store = makeStore()
    let deps = await startTelemetry(store)
    const restart = async (s = store) => {
      await deps.client.shutdownTelemetry()
      deps = await startTelemetry(s)
    }
    const cp = () => deps.checkpointDailyUsage(store, { now })
    deps.ws()
    expect([cp(), pendingOf(store)]).toEqual([true, [row(D1, 1)]])
    now += 2 * MIN
    deps.ws()
    expect([cp(), pendingOf(store)]).toEqual([false, [row(D1, 1)]])
    now += MIN
    await restart()
    expect(pendingOf(store)).toEqual([row(D1, 2)])
    deps.client.track('agent_started', AGENT)
    now = DAY2_EARLY
    await restart()
    expect(pendingOf(store)).toEqual([row(D1, 2, { agentStartsByKind: { codex: 1 } })])
    await deps.report()
    expect([claimedOf(store), pendingOf(store)]).toEqual([D1, undefined])
    expect(sentUsage()).toMatchObject([
      {
        usage_day: D1_STR,
        agent_starts_total: 1,
        agent_started_kind_codex: 1,
        workspaces_created: 2
      }
    ])
    await restart()
    await deps.report()
    deps.ws()
    await deps.client.shutdownTelemetry()
    expect(pendingOf(store)).toEqual([row(D2, 1)])
    now = DAY4_NOON
    deps = await startTelemetry(store)
    await deps.report()
    await restart(makeStore(pendingPatch([row(utcDayIndex(DAY4_NOON) - 1, 9)], ALT_ID)))
    await deps.report()
    expect(sentUsage()).toHaveLength(1)
    await deps.client.shutdownTelemetry()
  })

  it('clears pending counts on user opt-out and live team policy disable, and rechecks ownership on send', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const setPolicy = await setupTeam(false)
    for (const disable of [
      (d: Deps) => d.client.setOptIn('settings', false),
      () => setPolicy(true)
    ]) {
      now = DAY1_NOON
      const store = makeStore()
      const deps = await startTelemetry(store)
      deps.ws()
      expect(deps.checkpointDailyUsage(store, { now })).toBe(true)
      await disable(deps)
      expect(pendingOf(store)).toBeUndefined()
      deps.ws()
      now = DAY2_EARLY
      await deps.report()
      await deps.client.shutdownTelemetry()
    }
    await setPolicy(false)
    const ownershipStore = makeStore(pendingPatch([row(D1, 3)]), {
      onFlush: () => releaseOwnerLock?.()
    })
    const deps = await startTelemetry(ownershipStore)
    await deps.report()
    expect(sentUsage()).toHaveLength(0)
    await deps.client.shutdownTelemetry()
  })

  it('stays silent in backend mode, serve mode, and opted-out profiles', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const modes: [string, Store, InitTelemetryOptions?][] = [
      ['backend', makeStore(), { desktopCoreOwner: 'backend' }],
      ['serve', makeStore(), { isServeMode: true }],
      ['opt-out', makeStore({ optedIn: false })]
    ]
    for (const [label, store, options] of modes) {
      now = DAY1_NOON
      let deps = await startTelemetry(store, options)
      deps.client.track('agent_started', AGENT)
      deps.ws()
      deps.recordFeatureInteraction(makeFeatureOps(), 'cmd-j')
      await deps.client.shutdownTelemetry()
      expect(pendingOf(store), label).toBeUndefined()
      now = DAY2_EARLY
      deps = await startTelemetry(store, options)
      await deps.report()
      expect(sentUsage(), label).toHaveLength(0)
      await deps.client.shutdownTelemetry()
    }
  })

  it('drops deferred usage_daily on policy toggle, opt-out, ownership loss, or install replacement before SDK start', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(DAY2_EARLY)
    const setPolicy = await setupTeam(false)
    const runCase = async (
      beforeReplay: (s: Store, d: Deps) => Promise<void> | void,
      optOutReplay = false
    ) => {
      captured.length = 0
      const store = makeStore(pendingPatch([row(D1, 2)]))
      const deps = await startTelemetry(store, { deferStart: true })
      if (optOutReplay) {
        expect(deps.client.track('app_opened', {})).toBe(true)
      }
      await deps.report()
      expect(claimedOf(store)).toBe(D1)
      await beforeReplay(store, deps)
      if (!optOutReplay) {
        await deps.startSdk()
      }
      expect(sentUsage()).toHaveLength(0)
      await deps.client.shutdownTelemetry()
    }
    await runCase(async () => {
      await setPolicy(true)
      await setPolicy(false)
    })
    await runCase(async (_s, d) => {
      await d.client.setOptIn('settings', false)
      expect(captured.map((m) => m.event)).toEqual(['app_opened', 'telemetry_opted_out'])
    }, true)
    await runCase(() => releaseOwnerLock?.())
    await runCase((s) => {
      s.updateSettings({ telemetry: { ...s.getSettings().telemetry!, installId: ALT_ID } })
    })
  })

  it('emits 12 UTC days without restarting while keeping the 10-row remote_outcomes_daily allowance independent', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const store = makeStore()
    const { client, ws, createDailyUsageReporter } = await startTelemetry(store)
    const reportUsage = createDailyUsageReporter(store)
    const remoteAdmissions: boolean[] = []
    for (let i = 1; i <= 12; i += 1) {
      ws()
      now = DAY1_NOON + i * DAY_MS
      await reportUsage()
      if (i <= 11) {
        const usage_day = new Date((D1 + i - 1) * DAY_MS).toISOString().slice(0, 10)
        remoteAdmissions.push(client.track('remote_outcomes_daily', { usage_day, host_ok: 1 }))
      }
    }
    expect([sentUsage().length, new Set(sentUsage().map((e) => e.usage_day)).size]).toEqual([
      12, 12
    ])
    expect(remoteAdmissions).toEqual([...Array.from({ length: 10 }, () => true), false])
    expect(eventsOf('remote_outcomes_daily')).toHaveLength(10)
    await client.shutdownTelemetry()
  })

  it('swallows getSettings failures during checkpoint, cleanup, and shutdown while preserving dirty state', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(DAY1_NOON)
    let failGet = false
    const store = makeStore(undefined, { throwGet: () => failGet })
    const { client, ws, checkpointDailyUsage, clearPendingDailyUsage } = await startTelemetry(store)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cp = () => checkpointDailyUsage(store, { force: true, now: DAY1_NOON })
    const whileFailing = async <T>(fn: () => T) => {
      failGet = true
      try {
        return await fn()
      } finally {
        failGet = false
      }
    }
    ws()
    expect(await whileFailing(cp)).toBe(false)
    expect([cp(), pendingOf(store)]).toEqual([true, [row(D1, 1)]])
    ws()
    await expect(whileFailing(() => clearPendingDailyUsage(store))).resolves.toBeUndefined()
    ws()
    await expect(whileFailing(() => client.shutdownTelemetry())).resolves.toBeUndefined()
    expect(client.isTelemetryEnabled()).toBe(false)
  })

  it('reports usage_daily and checkpoints on 5-minute cadence when bot subsystems are deferred, with unref timers and clean stop', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(DAY2_EARLY)
    const [{ loadedBotSubsystems }, { DeferredAutomationService }] = await Promise.all([
      import('../runtime/construction/bot-subsystems-slot'),
      import('../core-desktop/deferred-automation-service')
    ])
    const deferred = new DeferredAutomationService()
    deferred.start()
    expect(loadedBotSubsystems()).toBeNull()
    const store = makeStore(pendingPatch([row(D1, 4)]))
    await withScheduler(store, async ({ ws }, stop, unrefCalls) => {
      expect(unrefCalls()).toBe(1)
      await tick(0)
      expect(sentUsage()).toMatchObject([{ usage_day: D1_STR, workspaces_created: 4 }])
      expect(loadedBotSubsystems()).toBeNull()
      ws()
      expect(unrefCalls()).toBe(2)
      await tick(2 * MIN)
      expect(pendingOf(store)).toBeUndefined()
      ws()
      await tick(3 * MIN)
      expect(pendingOf(store)).toEqual([row(D2, 2)])
      await tick(DAY3_EARLY - Date.now())
      expect(sentUsage()).toMatchObject([
        { usage_day: D1_STR, workspaces_created: 4 },
        { usage_day: '2026-12-21', workspaces_created: 2 }
      ])
      stop()
      ws()
      await tick(10 * MIN)
      expect([pendingOf(store), loadedBotSubsystems()]).toEqual([undefined, null])
    })
    deferred.stop()
  })

  it('reconciles a midnight-spanning checkpoint timer and retries failed checkpoint writes after 5 minutes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 11, 20, 23, 58, 0))
    let failNext = false
    let attempts = 0
    const store = makeStore(undefined, {
      throwUpdate: () => {
        attempts += 1
        return failNext ? !(failNext = false) : false
      }
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await withScheduler(store, async ({ ws }, stop, unrefCalls) => {
      const step = async (failWrite = false) => {
        await tick(59_000)
        failNext = failWrite
        ws()
        await tick(4 * MIN + 1_000)
      }
      await tick(0)
      ws()
      await tick(2 * MIN + 1_000)
      expect(sentUsage()).toMatchObject([{ usage_day: D1_STR, workspaces_created: 1 }])
      await step()
      expect(pendingOf(store)).toEqual([row(D2, 1)])
      const [before, unrefBefore] = [attempts, unrefCalls()]
      await step(true)
      expect([attempts, unrefCalls()]).toEqual([before + 1, unrefBefore + 2])
      await tick(4 * MIN)
      expect(attempts).toBe(before + 1)
      await tick(MIN)
      expect([attempts, pendingOf(store)]).toEqual([before + 2, [row(D2, 2)]])
      await step(true)
      const atStop = attempts
      stop()
      await tick(10 * MIN)
      expect(attempts).toBe(atStop)
    })
  })

  it('preserves yesterday counts when a counted event arrives during a rejected claim write', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(DAY2_EARLY)
    let rejectNext = true
    let onFlush: (() => void) | null = null
    const store = makeStore(pendingPatch([row(D1, 3)]), {
      onFlush: () => onFlush?.(),
      rejectFlush: () => (rejectNext ? !(rejectNext = false) : false)
    })
    const { client, ws, report, checkpointDailyUsage, recordFeatureInteraction } =
      await startTelemetry(store)
    onFlush = () => {
      expect(claimedOf(store)).toBe(D1)
      ws()
      recordFeatureInteraction(makeFeatureOps(), 'cmd-j')
    }
    await report()
    onFlush = null
    expect([sentUsage().length, claimedOf(store)]).toEqual([0, undefined])
    expect(checkpointDailyUsage(store, { force: true, now: DAY2_EARLY })).toBe(true)
    const d2Row = row(D2, 1, { featureInteractions: { 'cmd-j': 1 } })
    expect(pendingOf(store)).toEqual([row(D1, 3), d2Row])
    await report()
    expect(sentUsage()).toMatchObject([{ usage_day: D1_STR, workspaces_created: 3 }])
    expect(pendingOf(store)).toEqual([d2Row])
    await client.shutdownTelemetry()
  })

  it('discards malformed null entries during claim pruning and arms checkpoint timer after dirty restore', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(DAY2_EARLY)
    const cases: [unknown[], unknown][] = [
      [[null, row(D1, 2)], undefined],
      [[null, row(D1, 2), row(D2, 5)], [row(D2, 5)]]
    ]
    for (const [days, expected] of cases) {
      captured.length = 0
      const store = makeStore(pendingPatch(days))
      const { client, report } = await startTelemetry(store)
      await expect(report()).resolves.toBeUndefined()
      expect([claimedOf(store), pendingOf(store)]).toEqual([D1, expected])
      expect(sentUsage()).toMatchObject([{ usage_day: D1_STR, workspaces_created: 2 }])
      await client.shutdownTelemetry()
    }
    // Restoring [null, today] sets dirty during restore; subsequent mutation still arms checkpoint timer.
    vi.useFakeTimers()
    vi.setSystemTime(DAY2_EARLY)
    const dirtyStore = makeStore({ usageDailyDay: D1, ...pendingPatch([null, row(D2, 1)]) })
    await withScheduler(dirtyStore, async ({ ws }) => {
      await tick(0)
      ws()
      await tick(5 * MIN)
      expect(pendingOf(dirtyStore)).toEqual([row(D2, 2)])
    })
  })
})
