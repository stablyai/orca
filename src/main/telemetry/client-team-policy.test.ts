import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { Store } from '../persistence/loading-store/store'

const fakeInstances: FakePostHog[] = []

type CapturedMsg = { event: string; properties: Record<string, unknown> }

class FakePostHog {
  optedOut = false
  optInCalls = 0
  optOutCalls = 0
  captured: CapturedMsg[] = []
  pendingOptIn: (() => void) | null = null
  deferNextOptIn = false

  constructor() {
    fakeInstances.push(this)
  }

  optOut(): Promise<void> {
    this.optOutCalls += 1
    this.optedOut = true
    return Promise.resolve()
  }

  optIn(): Promise<void> {
    this.optInCalls += 1
    if (this.deferNextOptIn) {
      this.deferNextOptIn = false
      return new Promise<void>((resolve) => {
        this.pendingOptIn = () => {
          this.optedOut = false
          this.pendingOptIn = null
          resolve()
        }
      })
    }
    this.optedOut = false
    return Promise.resolve()
  }

  capture(message: CapturedMsg): void {
    this.captured.push(message)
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
  getAppEnvironment: () => ({ getVersion: () => '1.5.0' }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

const TEAM_ROOT = '/tmp/orca-telemetry-team-policy-test'
const PROFILE = {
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
    identity: {
      userId: 'user-1',
      cloudProfileId: 'cp-1'
    },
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

function makeStore(optedIn = true): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false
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

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('telemetry client live teamPolicy.disableTelemetry sync', () => {
  beforeEach(() => {
    vi.resetModules()
    fakeInstances.length = 0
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
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('opts PostHog back in when a live cloud disableTelemetry veto is lifted, and opts out when re-enabled', async () => {
    const { initializeActiveTeamProfile, observeActiveTeamSession } =
      await import('../orca-profiles/cloud-auth/active-team-capabilities')
    const applyInitialSession = initializeActiveTeamProfile(TEAM_ROOT, PROFILE)
    applyInitialSession(makeTeamSession(true))
    await flushMicrotasks()

    const { initTelemetry, isTelemetryEnabled, onTelemetryAvailable, shutdownTelemetry, track } =
      await import('./client')
    const { firstHookHeardObserver } = await import('./agent-hook-telemetry')

    const store = makeStore()
    let scheduledStart: (() => void) | null = null
    initTelemetry(store, (start) => {
      scheduledStart = start
    })
    expect(store.getSettings().telemetry?.sharingWasOff).toBe(true)
    expect(store.getSettings().telemetry?.sharingResumedDay).toBeUndefined()

    scheduledStart!()
    await vi.waitFor(() => {
      expect(fakeInstances).toHaveLength(1)
    })
    const sdk = fakeInstances[0]
    expect(sdk.optedOut).toBe(true)
    expect(isTelemetryEnabled()).toBe(false)
    expect(firstHookHeardObserver.onHook).toBeNull()

    const availableListener = vi.fn()
    const stopListening = onTelemetryAvailable(availableListener)

    // Lifting the live cloud veto must call posthog.optIn() and re-enable tracking without restart.
    observeActiveTeamSession(TEAM_ROOT, PROFILE.id, makeTeamSession(false))
    await flushMicrotasks()

    expect(sdk.optInCalls).toBe(1)
    expect(sdk.optedOut).toBe(false)
    expect(isTelemetryEnabled()).toBe(true)
    expect(firstHookHeardObserver.onHook).not.toBeNull()
    expect(availableListener).toHaveBeenCalledTimes(1)
    // Sharing resumed mid-session: stamp the day so activity from while it was off is never sent.
    expect(store.getSettings().telemetry?.sharingWasOff).toBe(false)
    expect(store.getSettings().telemetry?.sharingResumedDay).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(track('app_opened', {})).toBe(true)
    expect(sdk.captured).toHaveLength(1)

    // Enabling the live cloud veto must call posthog.optOut() so the SDK accepts no further captures.
    observeActiveTeamSession(TEAM_ROOT, PROFILE.id, makeTeamSession(true))
    await flushMicrotasks()

    expect(sdk.optOutCalls).toBe(2)
    expect(sdk.optedOut).toBe(true)
    expect(isTelemetryEnabled()).toBe(false)
    expect(firstHookHeardObserver.onHook).toBeNull()
    expect(store.getSettings().telemetry?.sharingWasOff).toBe(true)
    expect(track('app_opened', {})).toBe(false)

    // Race: veto flips true -> false -> true while async optIn() is still in flight;
    // resolving optIn() must immediately re-enforce optOut() and not notify admission listeners.
    sdk.deferNextOptIn = true
    observeActiveTeamSession(TEAM_ROOT, PROFILE.id, makeTeamSession(false))
    await flushMicrotasks()
    expect(sdk.optInCalls).toBe(2)
    expect(sdk.pendingOptIn).not.toBeNull()

    observeActiveTeamSession(TEAM_ROOT, PROFILE.id, makeTeamSession(true))
    await flushMicrotasks()
    sdk.pendingOptIn!()
    await flushMicrotasks()

    expect(sdk.optedOut).toBe(true)
    expect(sdk.optOutCalls).toBe(3)
    expect(availableListener).toHaveBeenCalledTimes(1)

    stopListening()
    await shutdownTelemetry()

    // Post-shutdown team policy updates must not touch the shut-down SDK instance.
    observeActiveTeamSession(TEAM_ROOT, PROFILE.id, makeTeamSession(false))
    await flushMicrotasks()
    expect(sdk.optInCalls).toBe(2)
  })

  it('caps agent_hook_ran_long at once every two UTC days across restarts and skips it when telemetry is off', async () => {
    const { initTelemetry, shutdownTelemetry, track } = await import('./client')
    const { validate } = await import('./validator')
    const day0 = Date.UTC(2026, 11, 20, 12, 0, 0)
    const day0Number = Math.floor(day0 / 86_400_000)
    let now = day0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      // Strict schema rejects identifiers, paths or payloads.
      expect(
        validate('agent_hook_ran_long', {
          agent: 'claude',
          stage: 'input',
          paneKey: 'tab:pane'
        }).ok
      ).toBe(false)

      const startClient = async (store: Store): Promise<FakePostHog> => {
        const before = fakeInstances.length
        let start: (() => void) | null = null
        initTelemetry(store, (fn) => {
          start = fn
        })
        start!()
        await vi.waitFor(() => {
          expect(fakeInstances.length).toBe(before + 1)
        })
        return fakeInstances.at(-1)!
      }

      // Opted out: never emits and never consumes the two-day window.
      const optedOutStore = makeStore(false)
      const optedOutSdk = await startClient(optedOutStore)
      expect(track('agent_hook_ran_long', { agent: 'claude', stage: 'input' })).toBe(false)
      expect(optedOutStore.getSettings().telemetry?.agentHookRanLongDay).toBeUndefined()
      expect(optedOutSdk.captured).toHaveLength(0)
      await shutdownTelemetry()

      // Opted in: sends on day 0, drops repeat on day 0 and day +1 (even after restart), sends on day +2.
      const store = makeStore(true)
      const firstSdk = await startClient(store)
      expect(track('agent_hook_ran_long', { agent: 'claude', stage: 'input' })).toBe(true)
      expect(track('agent_hook_ran_long', { agent: 'antigravity', stage: 'listener' })).toBe(false)
      expect(store.getSettings().telemetry?.agentHookRanLongDay).toBe(day0Number)
      expect(firstSdk.captured).toHaveLength(1)

      now = day0 + 86_400_000
      expect(track('agent_hook_ran_long', { agent: 'claude', stage: 'files' })).toBe(false)

      // Simulate restart on day +1: persisted day must still suppress day +1.
      await shutdownTelemetry()
      const restartedSdk = await startClient(store)
      expect(track('agent_hook_ran_long', { agent: 'claude', stage: 'files' })).toBe(false)
      expect(restartedSdk.captured).toHaveLength(0)

      now = day0 + 2 * 86_400_000
      expect(track('agent_hook_ran_long', { agent: 'claude', stage: 'start' })).toBe(true)
      expect(store.getSettings().telemetry?.agentHookRanLongDay).toBe(day0Number + 2)
      expect(restartedSdk.captured).toHaveLength(1)
      await shutdownTelemetry()
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('deduplicates agent_started once per install, UTC day, and agent_kind in desktop main while leaving rejected starts, restarts, midnight rollover, backend owners, and serve mode intact', async () => {
    const { initTelemetry, shutdownTelemetry, track } = await import('./client')
    const { recordAgentStartTelemetry } = await import('../ipc/pty/pane/spawn-telemetry')
    let now = Date.UTC(2026, 11, 30, 23, 50, 0)
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)

    const startClient = async (
      store: Store,
      options?: Parameters<typeof initTelemetry>[2]
    ): Promise<FakePostHog> => {
      const before = fakeInstances.length
      let start: (() => void) | null = null
      initTelemetry(
        store,
        (fn) => {
          start = fn
        },
        options
      )
      start!()
      await vi.waitFor(() => {
        expect(fakeInstances.length).toBe(before + 1)
      })
      return fakeInstances.at(-1)!
    }

    const agentStarts = (sdk: FakePostHog) =>
      sdk.captured.filter((m) => m.event === 'agent_started')

    try {
      // Opted out: rejected first start never emits and never burns the day marker.
      const optedOutStore = makeStore(false)
      const optedOutSdk = await startClient(optedOutStore)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty'
        )
      ).toBe(false)
      expect(optedOutStore.getSettings().telemetry?.agentStartedDays).toBeUndefined()
      expect(agentStarts(optedOutSdk)).toHaveLength(0)
      await shutdownTelemetry()

      // Opted in: invalid payload never burns the day marker.
      const store = makeStore(true)
      const day1Sdk = await startClient(store)
      expect(
        track('agent_started', {
          agent_kind: 'claude-code',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentional invalid enum to verify rejected starts do not burn the day marker.
          launch_source: 'bogus' as 'sidebar',
          request_kind: 'new'
        })
      ).toBe(false)
      expect(store.getSettings().telemetry?.agentStartedDays).toBeUndefined()
      expect(agentStarts(day1Sdk)).toHaveLength(0)

      // First start for claude-code emits with original props; same-day repeat is suppressed; second kind still emits.
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'native_chat', request_kind: 'resume' },
          'structured'
        )
      ).toBe(true)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty'
        )
      ).toBe(false)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'codex', launch_source: 'command_palette', request_kind: 'new' },
          'pty'
        )
      ).toBe(true)
      expect(agentStarts(day1Sdk)).toHaveLength(2)
      expect(agentStarts(day1Sdk)[0].properties).toMatchObject({
        semantics_version: 2,
        backend: 'structured',
        agent_kind: 'claude-code',
        launch_source: 'native_chat',
        request_kind: 'resume'
      })
      expect(agentStarts(day1Sdk)[0].properties.sample_rate).toBeUndefined()
      expect(agentStarts(day1Sdk)[1].properties).toMatchObject({
        backend: 'pty',
        agent_kind: 'codex',
        launch_source: 'command_palette',
        request_kind: 'new'
      })
      expect(store.getSettings().telemetry?.agentStartedDays).toEqual({
        'claude-code': '2026-12-30',
        codex: '2026-12-30'
      })

      // Restart on same UTC day: persisted agentStartedDays suppresses repeat, allows unseen kind.
      await shutdownTelemetry()
      const restartedSdk = await startClient(store)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty'
        )
      ).toBe(false)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'gemini', launch_source: 'sidebar', request_kind: 'new' },
          'pty'
        )
      ).toBe(true)
      expect(agentStarts(restartedSdk)).toHaveLength(1)
      expect(agentStarts(restartedSdk)[0].properties.agent_kind).toBe('gemini')
      expect(store.getSettings().telemetry?.agentStartedDays).toEqual({
        'claude-code': '2026-12-30',
        codex: '2026-12-30',
        gemini: '2026-12-30'
      })

      // UTC midnight rollover: allows a new start and prunes yesterday's stale entries.
      now = Date.UTC(2026, 11, 31, 0, 0, 1)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty'
        )
      ).toBe(true)
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty'
        )
      ).toBe(false)
      expect(agentStarts(restartedSdk)).toHaveLength(2)
      expect(store.getSettings().telemetry?.agentStartedDays).toEqual({
        'claude-code': '2026-12-31'
      })
      await shutdownTelemetry()

      // Backend owner and serve mode stay unchanged (no daily suppression or agentStartedDays writes).
      for (const initOptions of [{ desktopCoreOwner: 'backend' as const }, { isServeMode: true }]) {
        const modeStore = makeStore(true)
        const modeSdk = await startClient(modeStore, initOptions)
        expect(
          recordAgentStartTelemetry(
            { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
            'pty'
          )
        ).toBe(true)
        expect(
          recordAgentStartTelemetry(
            { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
            'pty'
          )
        ).toBe(true)
        expect(agentStarts(modeSdk)).toHaveLength(2)
        expect(modeStore.getSettings().telemetry?.agentStartedDays).toBeUndefined()
        await shutdownTelemetry()
      }
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('preserves protected milestones and first-hook correlation when a same-day agent_started repeat is suppressed', async () => {
    const { initTelemetry, shutdownTelemetry, track } = await import('./client')
    const { firstHookHeardObserver } = await import('./agent-hook-telemetry')
    const { recordAgentStartTelemetry } = await import('../ipc/pty/pane/spawn-telemetry')
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 30, 12, 0, 0))

    try {
      const store = makeStore(true)
      let start: (() => void) | null = null
      initTelemetry(store, (fn) => {
        start = fn
      })
      start!()
      await vi.waitFor(() => {
        expect(fakeInstances).toHaveLength(1)
      })
      const sdk = fakeInstances[0]
      const captured = sdk.captured

      // Structured orchestration resume consumes today's claude-code agent_started slot without earning a milestone or terminal hook correlation.
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'orchestration', request_kind: 'resume' },
          'structured'
        )
      ).toBe(true)
      expect(captured.map((m) => m.event)).toEqual(['agent_started'])
      expect(
        store.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen
      ).toBeUndefined()

      // Subsequent local terminal start is suppressed for raw agent_started (returns false),
      // yet still records meaningful_activity_day and arms first-hook correlation.
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty',
          {
            settings: store.getSettings(),
            host: 'local',
            paneKey: 'tab-1:pane-1',
            freshStart: true
          }
        )
      ).toBe(false)
      expect(captured.filter((m) => m.event === 'agent_started')).toHaveLength(1)
      expect(captured.find((m) => m.event === 'meaningful_activity_day')?.properties).toMatchObject(
        {
          trigger: 'agent_started',
          install_cohort: 'existing'
        }
      )
      expect(store.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen).toBe(true)

      // First hook on that pane correlates as first_run: 'yes'.
      firstHookHeardObserver.onHook?.('claude', 'local', 'tab-1:pane-1')
      expect(captured.find((m) => m.event === 'agent_hook_first_heard')?.properties).toMatchObject({
        agent: 'claude',
        host: 'local',
        first_run: 'yes'
      })

      // first_agent_interaction remains emitted even when agent_prompt_sent itself is sampled out.
      const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
      try {
        expect(
          track('agent_prompt_sent', {
            agent_kind: 'claude-code',
            launch_source: 'sidebar',
            request_kind: 'new'
          })
        ).toBe(false)
      } finally {
        randomSpy.mockRestore()
      }
      expect(captured.find((m) => m.event === 'first_agent_interaction')?.properties).toMatchObject(
        {
          source: 'orca_send',
          agent_kind: 'claude-code',
          install_cohort: 'existing'
        }
      )
      await shutdownTelemetry()

      // Opted-out local terminal start must not write firstTerminalStartSeen.
      const optedOutStore = makeStore(false)
      let start2: (() => void) | null = null
      initTelemetry(optedOutStore, (fn) => {
        start2 = fn
      })
      start2!()
      await vi.waitFor(() => {
        expect(fakeInstances).toHaveLength(2)
      })
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty',
          {
            settings: optedOutStore.getSettings(),
            host: 'local',
            paneKey: 'tab-2:pane-2',
            freshStart: true
          }
        )
      ).toBe(false)
      expect(
        optedOutStore.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen
      ).toBeUndefined()
      await shutdownTelemetry()

      // Budget-denied first start with no day cursor must NOT consume first-hook attribution
      // (neither when meaningful_activity_day is unearned nor when already earned, and never in serve mode).
      const { consumeBurstToken, hasTelemetrySessionBudget } = await import('./burst-cap')
      const { eventSchemas } = await import('#shared/telemetry/telemetry-event-registry')
      const { isProtectedMilestoneEvent } = await import('./event-sampling')
      const isEventName = (name: string): name is keyof typeof eventSchemas =>
        Object.hasOwn(eventSchemas, name)
      const exhaustSessionBudget = (): void => {
        for (const name of Object.keys(eventSchemas)) {
          if (!isEventName(name) || name === 'agent_started' || isProtectedMilestoneEvent(name)) {
            continue
          }
          while (hasTelemetrySessionBudget() && consumeBurstToken(name)) {
            // Exhaust session ceiling before the first hook-enabled PTY start.
          }
          if (!hasTelemetrySessionBudget()) {
            break
          }
        }
        expect(hasTelemetrySessionBudget()).toBe(false)
      }

      for (const initOptions of [undefined, { isServeMode: true }]) {
        const budgetStore = makeStore(true)
        const before = fakeInstances.length
        let startBudget: (() => void) | null = null
        initTelemetry(
          budgetStore,
          (fn) => {
            startBudget = fn
          },
          initOptions
        )
        startBudget!()
        await vi.waitFor(() => {
          expect(fakeInstances.length).toBe(before + 1)
        })
        const budgetSdk = fakeInstances.at(-1)!
        exhaustSessionBudget()

        // First budget-denied start earns meaningful_activity_day but must not arm firstTerminalStartSeen.
        expect(
          recordAgentStartTelemetry(
            { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
            'pty',
            {
              settings: budgetStore.getSettings(),
              host: 'local',
              paneKey: 'tab-budget:pane-1',
              freshStart: true
            }
          )
        ).toBe(false)
        expect(budgetSdk.captured.filter((m) => m.event === 'agent_started')).toHaveLength(0)
        expect(budgetStore.getSettings().telemetry?.agentStartedDays).toBeUndefined()
        expect(
          budgetStore.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen
        ).toBeUndefined()

        // Second budget-denied start (now with meaningful_activity_day already earned) still must not arm it.
        expect(
          recordAgentStartTelemetry(
            { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
            'pty',
            {
              settings: budgetStore.getSettings(),
              host: 'local',
              paneKey: 'tab-budget:pane-2',
              freshStart: true
            }
          )
        ).toBe(false)
        expect(
          budgetStore.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen
        ).toBeUndefined()
        await shutdownTelemetry()
      }

      // Genuine same-day daily-suppressed repeat STILL arms first-hook correlation even after
      // meaningful_activity_day was already earned earlier that UTC day.
      const earnedStore = makeStore(true)
      const beforeEarned = fakeInstances.length
      let startEarned: (() => void) | null = null
      initTelemetry(earnedStore, (fn) => {
        startEarned = fn
      })
      startEarned!()
      await vi.waitFor(() => {
        expect(fakeInstances.length).toBe(beforeEarned + 1)
      })
      const earnedSdk = fakeInstances.at(-1)!
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'native_chat', request_kind: 'new' },
          'structured'
        )
      ).toBe(true)
      expect(earnedSdk.captured.map((m) => m.event)).toEqual([
        'meaningful_activity_day',
        'agent_started'
      ])
      expect(
        recordAgentStartTelemetry(
          { agent_kind: 'claude-code', launch_source: 'sidebar', request_kind: 'new' },
          'pty',
          {
            settings: earnedStore.getSettings(),
            host: 'local',
            paneKey: 'tab-earned:pane-1',
            freshStart: true
          }
        )
      ).toBe(false)
      expect(earnedSdk.captured.filter((m) => m.event === 'agent_started')).toHaveLength(1)
      expect(earnedStore.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen).toBe(
        true
      )
      firstHookHeardObserver.onHook?.('claude', 'local', 'tab-earned:pane-1')
      expect(
        earnedSdk.captured.find((m) => m.event === 'agent_hook_first_heard')?.properties
      ).toMatchObject({
        agent: 'claude',
        host: 'local',
        first_run: 'yes'
      })
      await shutdownTelemetry()
    } finally {
      nowSpy.mockRestore()
    }
  })
})
