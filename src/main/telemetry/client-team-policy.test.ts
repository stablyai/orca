import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { Store } from '../persistence/loading-store/store'

const fakeInstances: FakePostHog[] = []

class FakePostHog {
  optedOut = false
  optInCalls = 0
  optOutCalls = 0
  captured: unknown[] = []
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

  capture(message: unknown): void {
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

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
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

function makeStore(optedIn = true, installId = '11111111-1111-4111-8111-111111111111'): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn,
      installId,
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

  it('samples managed_agent_update at 5%, caps once per agent/trigger/result a UTC day across restarts, and honors opt-out', async () => {
    const { initTelemetry, shutdownTelemetry, track } = await import('./client')
    const { HEALTH_SAMPLE_RATE, isHealthSampled } = await import('./event-sampling')
    const { validate } = await import('./validator')
    const findId = (want: boolean): string => {
      for (let i = 0; i < 10_000; i += 1) {
        const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
        if (isHealthSampled(id) === want) {
          return id
        }
      }
      throw new Error('no matching installId')
    }
    const sampledId = findId(true)
    const unsampledId = findId(false)

    // Strict schema rejects versions, paths, and error text.
    expect(
      validate('managed_agent_update', {
        agent: 'claude',
        trigger: 'model_needed',
        result: 'updated',
        sample_rate: HEALTH_SAMPLE_RATE,
        version: '2.1.50'
      }).ok
    ).toBe(false)

    const day0 = Date.UTC(2026, 11, 28, 12, 0, 0)
    const day0Number = Math.floor(day0 / 86_400_000)
    let now = day0
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const startClient = async (store: Store): Promise<FakePostHog> => {
      const before = fakeInstances.length
      let start: (() => void) | null = null
      initTelemetry(store, (fn) => {
        start = fn
      })
      start!()
      await vi.waitFor(() => expect(fakeInstances.length).toBe(before + 1))
      return fakeInstances.at(-1)!
    }
    try {
      const payload = {
        agent: 'claude',
        trigger: 'model_needed',
        result: 'updated',
        sample_rate: HEALTH_SAMPLE_RATE
      } as const

      // Opted-out sampled install: emits nothing and writes no cursor.
      const optedOutStore = makeStore(false, sampledId)
      const optedOutSdk = await startClient(optedOutStore)
      expect(track('managed_agent_update', payload)).toBe(false)
      expect(optedOutStore.getSettings().telemetry?.managedAgentUpdateDay).toBeUndefined()
      expect(optedOutSdk.captured).toHaveLength(0)
      await shutdownTelemetry()

      // Unsampled opted-in install: emits nothing and writes no cursor.
      const unsampledStore = makeStore(true, unsampledId)
      const unsampledSdk = await startClient(unsampledStore)
      expect(track('managed_agent_update', payload)).toBe(false)
      expect(unsampledStore.getSettings().telemetry?.managedAgentUpdateDay).toBeUndefined()
      expect(unsampledSdk.captured).toHaveLength(0)
      await shutdownTelemetry()

      // Sampled opted-in install: once per (agent, trigger, result) per UTC day across restarts.
      const store = makeStore(true, sampledId)
      const firstSdk = await startClient(store)
      expect(track('managed_agent_update', payload)).toBe(true)
      expect(track('managed_agent_update', payload)).toBe(false)
      expect(track('managed_agent_update', { ...payload, result: 'download_failed' })).toBe(true)
      expect(track('managed_agent_update', { ...payload, agent: 'codex' })).toBe(true)
      expect(firstSdk.captured).toHaveLength(3)
      expect(store.getSettings().telemetry?.managedAgentUpdateDay).toEqual({
        day: day0Number,
        seen: [
          'claude:model_needed:updated',
          'claude:model_needed:download_failed',
          'codex:model_needed:updated'
        ]
      })

      // Restart on the same day keeps suppression; clock rollback does not recount; next UTC day resets.
      await shutdownTelemetry()
      const restartedSdk = await startClient(store)
      expect(track('managed_agent_update', payload)).toBe(false)
      now = day0 - 86_400_000
      expect(track('managed_agent_update', { ...payload, trigger: 'ordinary' })).toBe(false)
      now = day0 + 86_400_000
      expect(track('managed_agent_update', payload)).toBe(true)
      expect(restartedSdk.captured).toHaveLength(1)
      expect(store.getSettings().telemetry?.managedAgentUpdateDay).toEqual({
        day: day0Number + 1,
        seen: ['claude:model_needed:updated']
      })
      await shutdownTelemetry()
    } finally {
      nowSpy.mockRestore()
    }
  })
})
