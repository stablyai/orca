// Guards PR 2 daily usage_daily regressions: data loss across restart/UTC rollover, missed counts on sampled-out/budget-denied inputs, duplicate sends after restart, privacy leaks on opt-out/team policy disable, and unauthorized emission from renderer/backend/serve.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { InitTelemetryOptions } from './client'

const captured: { event: string; properties: Record<string, unknown> }[] = []

class FakePostHog {
  optedOut = false
  private captureListeners = new Set<(payload: unknown) => void>()

  optOut(): Promise<void> {
    this.optedOut = true
    return Promise.resolve()
  }

  optIn(): Promise<void> {
    this.optedOut = false
    return Promise.resolve()
  }

  capture(message: { event: string; properties: Record<string, unknown>; uuid?: string }): void {
    if (!this.optedOut) {
      captured.push(message)
      for (const listener of this.captureListeners) {
        listener(message)
      }
    }
  }

  on(event: string, listener: (payload: unknown) => void): () => void {
    if (event === 'capture') {
      this.captureListeners.add(listener)
      return () => {
        this.captureListeners.delete(listener)
      }
    }
    return () => {}
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }

  shutdown(): Promise<void> {
    return Promise.resolve()
  }
}

vi.mock('posthog-node', () => ({
  PostHog: FakePostHog
}))

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.9.0' }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

const INSTALL_ID = '11111111-1111-4111-8111-111111111111'
const DAY1_NOON = Date.UTC(2026, 11, 20, 12, 0, 0)
const DAY1_INDEX = utcDayIndex(DAY1_NOON)
const DAY2_EARLY = Date.UTC(2026, 11, 21, 0, 5, 0)
const DAY4_NOON = Date.UTC(2026, 11, 23, 12, 0, 0)

const TEAM_ROOT = '/tmp/orca-daily-usage-team-policy-test'
const TEAM_PROFILE = {
  id: 'profile-1',
  name: 'Work',
  avatar: { kind: 'initials' as const, initials: 'W', color: 'neutral' as const },
  kind: 'cloud-linked' as const,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  lastOpenedAt: 1_700_000_000_000,
  cloud: {
    userId: 'user-1',
    cloudProfileId: 'cp-1',
    email: 'alice@acme.com',
    activeOrgId: 'org-1',
    linkedAt: 1_700_000_000_000
  }
}

function makeTeamSession(disableTelemetry: boolean) {
  return {
    accessToken: 'test-access-token',
    refreshToken: 'test-refresh-token',
    expiresAt: 1_700_003_600_000,
    identity: { userId: 'user-1', cloudProfileId: 'cp-1' },
    organizations: [{ orgId: 'org-1', name: 'Acme', role: 'member' }],
    capabilities: {
      activeOrgId: 'org-1',
      orgName: 'Acme',
      orgSlug: 'acme',
      tier: 'enterprise' as const,
      flags: { team_settings: true },
      teamPolicy: { orgIds: ['org-1'], disableTelemetry },
      refreshedAt: 1_700_000_000_000
    }
  }
}

function makeStore(
  telemetryPatch?: Partial<NonNullable<GlobalSettings['telemetry']>>,
  onFlush?: () => Promise<void> | void
): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      sharingWasOff: false,
      installId: INSTALL_ID,
      existedBeforeTelemetryRelease: false,
      ...telemetryPatch
    }
  }
  const apply = (patch: Partial<GlobalSettings>): GlobalSettings => {
    settings = {
      ...settings,
      ...patch,
      ...(patch.telemetry !== undefined
        ? { telemetry: { ...settings.telemetry!, ...patch.telemetry } }
        : {})
    }
    return settings
  }
  const stub = {
    getActivityBarPosition: () => 'side' as const,
    getProfileStorageDirectory: () => '/tmp/orca-daily-usage-test',
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => apply(patch),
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
      const next = apply(opts?.deriveUpdates ? opts.deriveUpdates(settings) : patch)
      await onFlush?.()
      return next
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements every Store method used by telemetry.
  return stub as unknown as Store
}

function makeFeatureOps() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordFeatureInteraction only reads and writes state.ui and state.featureInteractionTelemetryBuckets.
  const state = {
    ui: {},
    featureInteractionTelemetryBuckets: {}
  } as PersistedState
  return {
    state,
    scheduleSave: () => {},
    notifyUIChanged: () => {},
    getUI: () => state.ui
  }
}

async function startTelemetry(
  store: Store,
  options?: InitTelemetryOptions,
  ownerPath: string | null = '/test-profile'
) {
  const lock = await import('../startup/profile-startup/desktop-profile-instance-lock')
  lock.setDesktopProfileTelemetryOwner(ownerPath)
  const client = await import('./client')
  const scheduledStarts: (() => void)[] = []
  client.initTelemetry(
    store,
    (fn) => {
      scheduledStarts.push(fn)
    },
    options
  )
  for (const start of scheduledStarts) {
    start()
  }
  await Promise.resolve()
  await Promise.resolve()
  return client
}

function usageDailyEvents() {
  return captured.filter((m) => m.event === 'usage_daily').map((m) => m.properties)
}

describe('usage_daily rollup and reporter', () => {
  beforeEach(() => {
    vi.resetModules()
    captured.length = 0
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
    const lock = await import('../startup/profile-startup/desktop-profile-instance-lock')
    lock.setDesktopProfileTelemetryOwner(null)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('counts all inputs including sampled-out and burst-capped events, rotates at UTC midnight before tick, and blocks renderer spoofing', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(Math, 'random').mockReturnValue(0.99)

    const store = makeStore()
    const client = await startTelemetry(store)
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')
    const { recordMobileViewOpened } = await import('./mobile-client-telemetry')
    const { recordFeatureInteraction } =
      await import('../persistence/applying-settings/feature-interaction-recording')
    const { registerTelemetryHandlers } = await import('../ipc/telemetry')
    const { validate } = await import('./validator')

    // Renderer IPC must reject main-owned usage_daily; strict schema rejects empty and unknown keys.
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const registrar: IpcHandleRegistrar = {
      handle: (channel, handler) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes the registered telemetry:track handler directly.
        handlers.set(channel, handler as (...args: unknown[]) => unknown)
      }
    }
    registerTelemetryHandlers(store, { registrar })
    expect(
      handlers.get('telemetry:track')?.({}, 'usage_daily', {
        usage_day: '2026-12-20',
        workspaces_created: 1
      })
    ).toBe(false)
    expect(validate('usage_daily', { usage_day: '2026-12-20' }).ok).toBe(false)
    expect(
      validate('usage_daily', {
        usage_day: '2026-12-20',
        feature_interactions: { 'not-a-feature': 1 }
      }).ok
    ).toBe(false)

    // 32 agent_started calls exceed the 30/min per-event burst cap; all 32 must still count.
    for (let i = 0; i < 31; i += 1) {
      client.track('agent_started', {
        semantics_version: 2,
        backend: 'pty',
        agent_kind: 'claude-code',
        launch_source: 'shortcut',
        request_kind: 'new'
      })
    }
    expect(
      client.track('agent_started', {
        semantics_version: 2,
        backend: 'structured',
        agent_kind: 'codex',
        launch_source: 'native_chat',
        request_kind: 'followup'
      })
    ).toBe(false)

    // First chat send is unsampled; repeats are sampled out at Math.random() = 0.99, yet all 4 count.
    expect(
      client.track('native_chat_message_sent', {
        agent_kind: 'codex',
        runtime: 'local',
        client: 'desktop'
      })
    ).toBe(true)
    for (let i = 0; i < 3; i += 1) {
      expect(
        client.track('native_chat_message_sent', {
          agent_kind: 'codex',
          runtime: 'local',
          client: 'desktop'
        })
      ).toBe(false)
    }

    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    client.track('workspace_created', { source: 'command_palette', from_existing_branch: true })

    // Phone dedup: two distinct views plus one duplicate on the same day -> 2 opens.
    recordMobileViewOpened(
      { clientKind: 'mobile', pairedDeviceId: 'phone-1' },
      { surface: 'chat', viewKey: 'chat:1', agent: () => 'codex', now: new Date(now) }
    )
    recordMobileViewOpened(
      { clientKind: 'mobile', pairedDeviceId: 'phone-1' },
      { surface: 'chat', viewKey: 'chat:1', agent: () => 'codex', now: new Date(now) }
    )
    recordMobileViewOpened(
      { clientKind: 'mobile', pairedDeviceId: 'phone-1' },
      { surface: 'terminal', viewKey: 'term:2', agent: () => null, now: new Date(now) }
    )

    // Real feature interactions count every call before the bucket gate (4th cmd-j stays in count_3_4).
    const featureOps = makeFeatureOps()
    recordFeatureInteraction(featureOps, 'cmd-j')
    recordFeatureInteraction(featureOps, 'cmd-j')
    recordFeatureInteraction(featureOps, 'cmd-j')
    recordFeatureInteraction(featureOps, 'cmd-j')
    recordFeatureInteraction(featureOps, 'browser')
    expect(
      captured.filter((m) => m.event === 'feature_interaction_usage_bucket_reached')
    ).toHaveLength(4)

    // Cross UTC midnight BEFORE any tick fires; Day 2 activity must stay in Day 2, not Day 1.
    now = DAY2_EARLY
    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    recordFeatureInteraction(featureOps, 'tasks')

    const reportUsage = createDailyUsageReporter(store)
    await reportUsage()
    await reportUsage()

    expect(store.getSettings().telemetry?.usageDailyDay).toBe(DAY1_INDEX)
    const sent = usageDailyEvents()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      usage_day: '2026-12-20',
      agent_starts_total: 32,
      agent_started_kind_claude_code: 31,
      agent_started_kind_codex: 1,
      native_chat_messages: 4,
      workspaces_created: 2,
      mobile_sessions_opened: 2,
      feature_interactions: { 'cmd-j': 4, browser: 1 }
    })

    // Advance to Day 3 and prove Day 2 rotated cleanly without losing its pre-tick activity.
    now = DAY2_EARLY + 86_400_000
    await reportUsage()
    expect(usageDailyEvents()).toHaveLength(2)
    expect(usageDailyEvents()[1]).toMatchObject({
      usage_day: '2026-12-21',
      workspaces_created: 1,
      feature_interactions: { tasks: 1 }
    })
    await client.shutdownTelemetry()
  })

  it('checkpoints on 5-minute cadence and shutdown, restores across restart without duplicates, skips empty/older days, and rejects stale identity', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const store = makeStore()
    let client = await startTelemetry(store)
    const { checkpointDailyUsage } = await import('./daily-usage-rollup')
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')

    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    expect(checkpointDailyUsage(store, { now })).toBe(true)
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX, workspacesCreated: 1 }
    ])

    // 2 minutes later: throttled below 5-minute interval; persisted checkpoint stays unchanged.
    now += 2 * 60_000
    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    expect(checkpointDailyUsage(store, { now })).toBe(false)
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX, workspacesCreated: 1 }
    ])

    // Clean shutdown forces checkpoint immediately.
    await client.shutdownTelemetry()
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX, workspacesCreated: 2 }
    ])

    // Same-day restart restores earlier counts before incrementing.
    now += 60_000
    client = await startTelemetry(store)
    client.track('agent_started', {
      semantics_version: 2,
      backend: 'pty',
      agent_kind: 'codex',
      launch_source: 'shortcut',
      request_kind: 'new'
    })
    await client.shutdownTelemetry()
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX, agentStartsByKind: { codex: 1 }, workspacesCreated: 2 }
    ])

    // Next day restart emits ONE report, clears Day 1 pending, and a second restart does not duplicate.
    now = DAY2_EARLY
    client = await startTelemetry(store)
    await createDailyUsageReporter(store)()
    expect(store.getSettings().telemetry?.usageDailyDay).toBe(DAY1_INDEX)
    expect(store.getSettings().telemetry?.usageDailyPending).toBeUndefined()
    expect(usageDailyEvents()).toHaveLength(1)
    expect(usageDailyEvents()[0]).toMatchObject({
      usage_day: '2026-12-20',
      agent_starts_total: 1,
      agent_started_kind_codex: 1,
      workspaces_created: 2
    })
    await client.shutdownTelemetry()

    client = await startTelemetry(store)
    await createDailyUsageReporter(store)()
    expect(usageDailyEvents()).toHaveLength(1)

    // Skipped day: Day 2 activity checkpointed, skip Day 3, launch on Day 4 -> nothing sent.
    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    await client.shutdownTelemetry()

    now = DAY4_NOON
    client = await startTelemetry(store)
    await createDailyUsageReporter(store)()
    expect(usageDailyEvents()).toHaveLength(1)
    await client.shutdownTelemetry()

    // Stale install identity in persisted pending data is rejected.
    const staleStore = makeStore({
      usageDailyPending: {
        installId: '99999999-9999-4999-8999-999999999999',
        days: [{ day: utcDayIndex(DAY4_NOON) - 1, workspacesCreated: 9 }]
      }
    })
    client = await startTelemetry(staleStore)
    await createDailyUsageReporter(staleStore)()
    expect(usageDailyEvents()).toHaveLength(1)
    await client.shutdownTelemetry()
  })

  it('clears pending counts on user opt-out and live team policy disable, and rechecks ownership on send', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const { initializeActiveTeamProfile, observeActiveTeamSession } =
      await import('../orca-profiles/cloud-auth/active-team-capabilities')
    const applyInitialSession = initializeActiveTeamProfile(TEAM_ROOT, TEAM_PROFILE)
    applyInitialSession(makeTeamSession(false))
    await Promise.resolve()

    const store = makeStore()
    let client = await startTelemetry(store)
    const { checkpointDailyUsage } = await import('./daily-usage-rollup')
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')

    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    expect(checkpointDailyUsage(store, { now })).toBe(true)
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toHaveLength(1)

    // User preference opt-out clears both in-memory and persisted pending counts.
    await client.setOptIn('settings', false)
    expect(store.getSettings().telemetry?.usageDailyPending).toBeUndefined()
    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })

    now = DAY2_EARLY
    await createDailyUsageReporter(store)()
    expect(usageDailyEvents()).toHaveLength(0)
    await client.shutdownTelemetry()

    // Live team policy disable clears pending counts and sends nothing.
    now = DAY1_NOON
    const policyStore = makeStore()
    client = await startTelemetry(policyStore)
    client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
    expect(checkpointDailyUsage(policyStore, { now })).toBe(true)
    expect(policyStore.getSettings().telemetry?.usageDailyPending?.days).toHaveLength(1)

    observeActiveTeamSession(TEAM_ROOT, TEAM_PROFILE.id, makeTeamSession(true))
    await Promise.resolve()
    expect(policyStore.getSettings().telemetry?.usageDailyPending).toBeUndefined()

    now = DAY2_EARLY
    await createDailyUsageReporter(policyStore)()
    expect(usageDailyEvents()).toHaveLength(0)
    await client.shutdownTelemetry()

    // Mid-flush ownership loss prevents send even after claim starts.
    const lock = await import('../startup/profile-startup/desktop-profile-instance-lock')
    observeActiveTeamSession(TEAM_ROOT, TEAM_PROFILE.id, makeTeamSession(false))
    await Promise.resolve()
    const ownershipStore = makeStore(
      {
        usageDailyPending: {
          installId: INSTALL_ID,
          days: [{ day: DAY1_INDEX, workspacesCreated: 3 }]
        }
      },
      () => {
        lock.setDesktopProfileTelemetryOwner(null)
      }
    )
    client = await startTelemetry(ownershipStore)
    await createDailyUsageReporter(ownershipStore)()
    expect(usageDailyEvents()).toHaveLength(0)
    await client.shutdownTelemetry()
  })

  it('stays silent in backend mode, serve mode, and opted-out profiles', async () => {
    let now = DAY1_NOON
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')
    const { recordFeatureInteraction } =
      await import('../persistence/applying-settings/feature-interaction-recording')

    const modes: {
      label: string
      store: Store
      options?: InitTelemetryOptions
    }[] = [
      { label: 'backend', store: makeStore(), options: { desktopCoreOwner: 'backend' } },
      { label: 'serve', store: makeStore(), options: { isServeMode: true } },
      { label: 'opt-out', store: makeStore({ optedIn: false }) }
    ]

    for (const mode of modes) {
      now = DAY1_NOON
      const client = await startTelemetry(mode.store, mode.options)
      const featureOps = makeFeatureOps()
      client.track('agent_started', {
        semantics_version: 2,
        backend: 'pty',
        agent_kind: 'codex',
        launch_source: 'shortcut',
        request_kind: 'new'
      })
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      recordFeatureInteraction(featureOps, 'cmd-j')
      await client.shutdownTelemetry()
      expect(mode.store.getSettings().telemetry?.usageDailyPending, mode.label).toBeUndefined()

      now = DAY2_EARLY
      const restarted = await startTelemetry(mode.store, mode.options)
      await createDailyUsageReporter(mode.store)()
      expect(usageDailyEvents(), mode.label).toHaveLength(0)
      await restarted.shutdownTelemetry()
    }
  })
})
