// Guards deferred-bot scheduling, rejected-claim bucket retention, warmed increment cost, and corrupted pending entry pruning.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { Store } from '../persistence/loading-store/store'

const captured: { event: string; properties: Record<string, unknown> }[] = []

class FakePostHog {
  optedOut = false

  optOut(): Promise<void> {
    this.optedOut = true
    return Promise.resolve()
  }

  optIn(): Promise<void> {
    this.optedOut = false
    return Promise.resolve()
  }

  capture(message: { event: string; properties: Record<string, unknown> }): void {
    if (!this.optedOut) {
      captured.push(message)
    }
  }

  on(): () => void {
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
const DAY3_EARLY = Date.UTC(2026, 11, 22, 0, 5, 0)

function makeStore(
  telemetryPatch?: Partial<NonNullable<GlobalSettings['telemetry']>>,
  options?: {
    onTentativeFlush?: () => void
    shouldRejectFlush?: () => boolean
    shouldThrowOnUpdate?: () => boolean
  }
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
    updateSettings: (patch: Partial<GlobalSettings>) => {
      if (options?.shouldThrowOnUpdate?.()) {
        throw new Error('simulated checkpoint write failure')
      }
      return apply(patch)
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
      const previous = settings
      const next = apply(opts?.deriveUpdates ? opts.deriveUpdates(settings) : patch)
      options?.onTentativeFlush?.()
      await Promise.resolve()
      if (options?.shouldRejectFlush?.()) {
        settings = previous
        throw new Error('simulated disk flush failure')
      }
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

async function startTelemetry(store: Store) {
  const lock = await import('../startup/profile-startup/desktop-profile-instance-lock')
  lock.setDesktopProfileTelemetryOwner('/test-profile')
  const client = await import('./client')
  const scheduledStarts: (() => void)[] = []
  client.initTelemetry(store, (fn) => {
    scheduledStarts.push(fn)
  })
  for (const start of scheduledStarts) {
    start()
  }
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  return client
}

function usageDailyEvents() {
  return captured.filter((m) => m.event === 'usage_daily').map((m) => m.properties)
}

describe('usage_daily scheduler and recovery regressions', () => {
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
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('reports usage_daily and checkpoints on 5-minute cadence when bot subsystems are deferred, with unref timers and clean stop', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(DAY2_EARLY)
    let stopScheduler: (() => void) | null = null
    try {
      const { loadedBotSubsystems } = await import('../runtime/construction/bot-subsystems-slot')
      const { DeferredAutomationService } =
        await import('../core-desktop/deferred-automation-service')

      expect(loadedBotSubsystems()).toBeNull()
      const deferredAutomations = new DeferredAutomationService()
      deferredAutomations.start()
      expect(loadedBotSubsystems()).toBeNull()

      const store = makeStore({
        usageDailyPending: {
          installId: INSTALL_ID,
          days: [{ day: DAY1_INDEX, workspacesCreated: 4 }]
        }
      })
      const client = await startTelemetry(store)
      const { startDailyUsageTelemetryScheduler } = await import('./daily-outcome-reporters')

      let unrefCalls = 0
      const realSetTimeout = globalThis.setTimeout
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spy wraps setTimeout to observe unref() calls on scheduled timers.
        ((cb: (...args: unknown[]) => void, ms?: number) => {
          const handle = realSetTimeout(cb, ms)
          const realUnref = handle.unref?.bind(handle)
          handle.unref = () => {
            unrefCalls += 1
            return realUnref ? realUnref() : handle
          }
          return handle
        }) as typeof globalThis.setTimeout
      )

      stopScheduler = startDailyUsageTelemetryScheduler(store)
      expect(unrefCalls).toBe(1)

      // Initial startup pass emits yesterday's report without loading bot subsystems.
      await vi.advanceTimersByTimeAsync(0)
      expect(usageDailyEvents()).toHaveLength(1)
      expect(usageDailyEvents()[0]).toMatchObject({
        usage_day: '2026-12-20',
        workspaces_created: 4
      })
      expect(loadedBotSubsystems()).toBeNull()

      // Dirty activity schedules a one-shot 5-minute checkpoint (unref'd); idle does not poll.
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      expect(unrefCalls).toBe(2)
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(store.getSettings().telemetry?.usageDailyPending).toBeUndefined()

      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
        { day: DAY1_INDEX + 1, workspacesCreated: 2 }
      ])

      // Crossing UTC midnight emits Day 2's summary without loading bot subsystems.
      await vi.advanceTimersByTimeAsync(DAY3_EARLY - Date.now())
      expect(usageDailyEvents()).toHaveLength(2)
      expect(usageDailyEvents()[1]).toMatchObject({
        usage_day: '2026-12-21',
        workspaces_created: 2
      })

      // Stopping clears timers and unsubscribes dirty listener so later activity is not checkpointed.
      stopScheduler()
      stopScheduler = null
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(store.getSettings().telemetry?.usageDailyPending).toBeUndefined()
      expect(loadedBotSubsystems()).toBeNull()

      deferredAutomations.stop()
      await client.shutdownTelemetry()
    } finally {
      stopScheduler?.()
    }
  })

  it('reconciles a checkpoint timer spanning UTC midnight and retries failed checkpoint writes after 5 minutes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 11, 20, 23, 58, 0))
    let stopScheduler: (() => void) | null = null
    try {
      let failNextCheckpointWrite = false
      let updateAttempts = 0
      const store = makeStore(undefined, {
        shouldThrowOnUpdate: () => {
          updateAttempts += 1
          if (failNextCheckpointWrite) {
            failNextCheckpointWrite = false
            return true
          }
          return false
        }
      })
      const client = await startTelemetry(store)
      const { startDailyUsageTelemetryScheduler } = await import('./daily-outcome-reporters')
      vi.spyOn(console, 'warn').mockImplementation(() => {})

      let unrefCalls = 0
      const realSetTimeout = globalThis.setTimeout
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spy wraps setTimeout to observe unref() calls on scheduled timers.
        ((cb: (...args: unknown[]) => void, ms?: number) => {
          const handle = realSetTimeout(cb, ms)
          const realUnref = handle.unref?.bind(handle)
          handle.unref = () => {
            unrefCalls += 1
            return realUnref ? realUnref() : handle
          }
          return handle
        }) as typeof globalThis.setTimeout
      )

      stopScheduler = startDailyUsageTelemetryScheduler(store)
      await vi.advanceTimersByTimeAsync(0)

      // Day 1 activity 2 minutes before UTC midnight arms a 5-minute checkpoint timer spanning midnight.
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      await vi.advanceTimersByTimeAsync(2 * 60_000 + 1_000)
      expect(usageDailyEvents()).toHaveLength(1)
      expect(usageDailyEvents()[0]).toMatchObject({
        usage_day: '2026-12-20',
        workspaces_created: 1
      })

      // Day 2 activity shortly after midnight reconciles cleanly and persists within 5 minutes (not next midnight).
      await vi.advanceTimersByTimeAsync(59_000)
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 1_000)
      expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
        { day: DAY1_INDEX + 1, workspacesCreated: 1 }
      ])

      // A single failed checkpoint write re-schedules an unref'd 5-minute retry (no tight loop) and persists on retry.
      await vi.advanceTimersByTimeAsync(59_000)
      failNextCheckpointWrite = true
      const attemptsBeforeFailure = updateAttempts
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      const unrefBeforeFailure = unrefCalls
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 1_000)
      expect(updateAttempts).toBe(attemptsBeforeFailure + 1)
      expect(unrefCalls).toBe(unrefBeforeFailure + 1)
      expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
        { day: DAY1_INDEX + 1, workspacesCreated: 1 }
      ])

      await vi.advanceTimersByTimeAsync(4 * 60_000)
      expect(updateAttempts).toBe(attemptsBeforeFailure + 1)

      await vi.advanceTimersByTimeAsync(60_000)
      expect(updateAttempts).toBe(attemptsBeforeFailure + 2)
      expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
        { day: DAY1_INDEX + 1, workspacesCreated: 2 }
      ])

      // Stopping clears a pending retry timer so no late write fires after shutdown.
      await vi.advanceTimersByTimeAsync(59_000)
      failNextCheckpointWrite = true
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 1_000)
      const attemptsAtStop = updateAttempts
      stopScheduler()
      stopScheduler = null
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(updateAttempts).toBe(attemptsAtStop)
      expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
        { day: DAY1_INDEX + 1, workspacesCreated: 2 }
      ])

      await client.shutdownTelemetry()
    } finally {
      stopScheduler?.()
    }
  })

  it('preserves yesterday counts when a counted event arrives during a rejected claim write and keeps warmed increments enumeration-free', async () => {
    const now = DAY2_EARLY
    vi.spyOn(Date, 'now').mockReturnValue(now)

    let rejectNextFlush = true
    let onTentativeFlush: (() => void) | null = null
    const store = makeStore(
      {
        usageDailyPending: {
          installId: INSTALL_ID,
          days: [{ day: DAY1_INDEX, workspacesCreated: 3 }]
        }
      },
      {
        onTentativeFlush: () => onTentativeFlush?.(),
        shouldRejectFlush: () => {
          if (rejectNextFlush) {
            rejectNextFlush = false
            return true
          }
          return false
        }
      }
    )

    const client = await startTelemetry(store)
    const { checkpointDailyUsage, recordFeatureInteractionUsage } =
      await import('./daily-usage-rollup')
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')
    const { recordFeatureInteraction } =
      await import('../persistence/applying-settings/feature-interaction-recording')
    const featureOps = makeFeatureOps()

    onTentativeFlush = () => {
      expect(store.getSettings().telemetry?.usageDailyDay).toBe(DAY1_INDEX)
      client.track('workspace_created', { source: 'sidebar', from_existing_branch: false })
      recordFeatureInteraction(featureOps, 'cmd-j')
    }

    await createDailyUsageReporter(store)()
    onTentativeFlush = null

    expect(usageDailyEvents()).toHaveLength(0)
    expect(store.getSettings().telemetry?.usageDailyDay).toBeUndefined()

    // Next checkpoint preserves yesterday's bucket alongside today's activity after rollback.
    expect(checkpointDailyUsage(store, { force: true, now })).toBe(true)
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX, workspacesCreated: 3 },
      { day: DAY1_INDEX + 1, workspacesCreated: 1, featureInteractions: { 'cmd-j': 1 } }
    ])

    // Once durable writes recover, yesterday's counts are reported and today's row stays persisted.
    await createDailyUsageReporter(store)()
    expect(usageDailyEvents()).toHaveLength(1)
    expect(usageDailyEvents()[0]).toMatchObject({
      usage_day: '2026-12-20',
      workspaces_created: 3
    })
    expect(store.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX + 1, workspacesCreated: 1, featureInteractions: { 'cmd-j': 1 } }
    ])

    // Warmed same-day increments at N=100 and N=1,000 perform zero Object.keys or Map enumerations.
    const liveSettings = store.getSettings()
    recordFeatureInteractionUsage('browser', liveSettings, INSTALL_ID, now)
    for (const count of [100, 1_000]) {
      const spies = [
        vi.spyOn(Object, 'keys'),
        vi.spyOn(Object, 'entries'),
        vi.spyOn(Map.prototype, Symbol.iterator),
        vi.spyOn(Map.prototype, 'keys'),
        vi.spyOn(Map.prototype, 'entries'),
        vi.spyOn(Map.prototype, 'values'),
        vi.spyOn(Map.prototype, 'forEach')
      ]
      for (let i = 0; i < count; i += 1) {
        recordFeatureInteractionUsage('browser', liveSettings, INSTALL_ID, now)
      }
      for (const spy of spies) {
        expect(spy, `N=${count}`).not.toHaveBeenCalled()
        spy.mockRestore()
      }
    }

    await client.shutdownTelemetry()
  })

  it('discards malformed null entries in persisted usageDailyPending.days during claim pruning without throwing', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(DAY2_EARLY)

    // Case 1: [null, validYesterdayEntry] clears pending cleanly after claiming yesterday.
    const corruptedOnlyYesterday = makeStore({
      usageDailyPending: {
        installId: INSTALL_ID,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating corrupted on-disk JSON.
        days: [null, { day: DAY1_INDEX, workspacesCreated: 2 }] as unknown as NonNullable<
          NonNullable<GlobalSettings['telemetry']>['usageDailyPending']
        >['days']
      }
    })
    let client = await startTelemetry(corruptedOnlyYesterday)
    const { createDailyUsageReporter } = await import('./daily-outcome-reporters')
    await expect(createDailyUsageReporter(corruptedOnlyYesterday)()).resolves.toBeUndefined()
    expect(corruptedOnlyYesterday.getSettings().telemetry?.usageDailyDay).toBe(DAY1_INDEX)
    expect(corruptedOnlyYesterday.getSettings().telemetry?.usageDailyPending).toBeUndefined()
    expect(usageDailyEvents()).toHaveLength(1)
    expect(usageDailyEvents()[0]).toMatchObject({
      usage_day: '2026-12-20',
      workspaces_created: 2
    })
    await client.shutdownTelemetry()

    // Case 2: [null, validYesterdayEntry, validTodayEntry] drops null/yesterday and retains today.
    captured.length = 0
    const corruptedWithToday = makeStore({
      usageDailyPending: {
        installId: INSTALL_ID,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating corrupted on-disk JSON.
        days: [
          null,
          { day: DAY1_INDEX, workspacesCreated: 2 },
          { day: DAY1_INDEX + 1, workspacesCreated: 5 }
        ] as unknown as NonNullable<
          NonNullable<GlobalSettings['telemetry']>['usageDailyPending']
        >['days']
      }
    })
    client = await startTelemetry(corruptedWithToday)
    await expect(createDailyUsageReporter(corruptedWithToday)()).resolves.toBeUndefined()
    expect(corruptedWithToday.getSettings().telemetry?.usageDailyDay).toBe(DAY1_INDEX)
    expect(corruptedWithToday.getSettings().telemetry?.usageDailyPending?.days).toEqual([
      { day: DAY1_INDEX + 1, workspacesCreated: 5 }
    ])
    expect(usageDailyEvents()).toHaveLength(1)
    expect(usageDailyEvents()[0]).toMatchObject({
      usage_day: '2026-12-20',
      workspaces_created: 2
    })
    await client.shutdownTelemetry()
  })
})
