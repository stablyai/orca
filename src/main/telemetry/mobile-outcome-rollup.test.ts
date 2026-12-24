import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { generateKeyPair } from '../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  MOBILE_OUTCOME_SAMPLE_RATE,
  ReportMobileOutcomeParams
} from '../../shared/rpc-contract/client-ui/client-events-params'
import type { EventName } from '../../shared/telemetry/telemetry-event-classification'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { Store } from '../persistence/loading-store/store'
import {
  MobileSocketWiring,
  type MobileSocketTransport,
  type MobileSocketTransportMetadata
} from '../runtime/rpc/mobile/mobile-socket-wiring'
import type { E2EEAuthenticatedDevice } from '../runtime/rpc/server/mobile-e2ee-authenticated-device'
import type { DeviceEntry } from '../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../runtime/rpc/server/pairing/device-registry'
import { consumeBurstToken, hasTelemetrySessionBudget, resetBurstCapsForSession } from './burst-cap'
import { telemetryAtLaunch, telemetryWithOptIn } from './consent'
import { telemetryEventSampleRate } from './event-sampling'
import {
  MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP,
  bindSession,
  createRelayConnectOutcomeObserver,
  flushMobileOutcomes,
  isInstallIdInMobileOutcomeSample,
  mobileOutcomeCounterKey,
  resetMobileOutcomeRollupForSession,
  rollUpMobileOutcome
} from './mobile-outcome-rollup'

const DAY_MS = 86_400_000
const SAMPLED_ID = '07a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b'
const UNSAMPLED_ID = '08a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b'

const CONSENT_ENV_VARS = [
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
]

function createFakeStore(
  telemetryOverrides: Partial<NonNullable<GlobalSettings['telemetry']>> = {}
): Pick<Store, 'getSettings' | 'updateSettings'> {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      installId: SAMPLED_ID,
      existedBeforeTelemetryRelease: false,
      ...telemetryOverrides
    }
  }
  return {
    getSettings: () => settings,
    updateSettings: (patch) => {
      // Mirror settings-update.ts's shallow merge on telemetry.
      const mergedTelemetry =
        patch.telemetry !== undefined
          ? { ...settings.telemetry, ...patch.telemetry }
          : settings.telemetry
      settings = {
        ...settings,
        ...patch,
        ...(mergedTelemetry !== undefined ? { telemetry: mergedTelemetry } : {})
      }
      return settings
    }
  }
}

beforeEach(() => {
  resetMobileOutcomeRollupForSession()
  resetBurstCapsForSession()
  for (const name of CONSENT_ENV_VARS) {
    vi.stubEnv(name, '')
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('mobile outcome rollup', () => {
  it('gates installs deterministically on the 8/256 (00-07) cohort', () => {
    for (const prefix of ['00', '01', '02', '03', '04', '05', '06', '07']) {
      expect(isInstallIdInMobileOutcomeSample(`${prefix}abcdef-0000-4000-8000-000000000000`)).toBe(
        true
      )
    }
    expect(isInstallIdInMobileOutcomeSample('07ABCDEF')).toBe(true)
    for (const bad of ['', null, undefined, '0', '08abcdef', '0fabcdef', 'ffabcdef', 'zzabcdef']) {
      expect(isInstallIdInMobileOutcomeSample(bad)).toBe(false)
    }

    const unsampledStore = createFakeStore({ installId: UNSAMPLED_ID })
    const sent: unknown[] = []
    const emit = (_name: string, row: unknown) => sent.push(row) > 0
    const day1 = Date.UTC(2026, 11, 20, 12)
    expect(
      rollUpMobileOutcome(
        { feature: 'pair_exchange', result: 'success' },
        day1,
        unsampledStore,
        emit,
        () => true
      )
    ).toBe(false)
    expect(unsampledStore.getSettings().telemetry?.mobileOutcomes).toBeUndefined()
    expect(sent).toEqual([])
  })

  it('persists mixed counts across same-day restarts, clears before emitting on next day, and is idempotent on repeat flush', () => {
    const store = createFakeStore()
    const sent: unknown[] = []
    let savedDuringEmit: unknown = 'not-checked'
    const emit = (_name: string, row: unknown) => {
      savedDuringEmit = store.getSettings().telemetry?.mobileOutcomes
      sent.push(row)
      return true
    }

    const day1 = Date.UTC(2026, 11, 20, 10)
    expect(
      rollUpMobileOutcome(
        { feature: 'pair_exchange', result: 'success' },
        day1,
        store,
        emit,
        () => true
      )
    ).toBe(true)
    expect(
      rollUpMobileOutcome(
        { feature: 'pair_exchange', result: 'failure', reason: 'ticket_window_closed' },
        day1 + 1_000,
        store,
        emit,
        () => true
      )
    ).toBe(true)
    // Simulate restart on the same UTC day: app-open flush keeps unfinished day intact.
    resetMobileOutcomeRollupForSession()
    expect(flushMobileOutcomes(day1 + 2_000, store, emit, () => true)).toBe(true)
    expect(sent).toEqual([])
    expect(
      rollUpMobileOutcome(
        { feature: 'relay_connect', result: 'failure', reason: 'registry_unavailable' },
        day1 + 3_000,
        store,
        emit,
        () => true
      )
    ).toBe(true)
    expect(
      rollUpMobileOutcome(
        { feature: 'switch_send', result: 'success' },
        day1 + 4_000,
        store,
        emit,
        () => true
      )
    ).toBe(true)

    // Next UTC day flush clears saved counts and advances lastEmittedDay before emit runs.
    const day2 = day1 + DAY_MS
    expect(flushMobileOutcomes(day2, store, emit, () => true)).toBe(true)
    expect(savedDuringEmit).toEqual({ lastEmittedDay: '2026-12-20' })
    expect(sent).toEqual([
      {
        usage_day: '2026-12-20',
        sample_rate: MOBILE_OUTCOME_SAMPLE_RATE,
        pair_exchange_success: 1,
        pair_exchange_failure_ticket_window_closed: 1,
        relay_connect_failure_registry_unavailable: 1,
        switch_send_success: 1
      }
    ])
    expect(eventSchemas.mobile_outcomes_daily.safeParse(sent[0]).success).toBe(true)

    // Repeat launches on the same or later day emit no second row.
    expect(flushMobileOutcomes(day2 + 5_000, store, emit, () => true)).toBe(true)
    expect(flushMobileOutcomes(day2 + DAY_MS, store, emit, () => true)).toBe(true)
    expect(sent).toHaveLength(1)

    // Backward clock to already-emitted day does not re-accumulate or re-emit.
    expect(
      rollUpMobileOutcome(
        { feature: 'send', result: 'success' },
        day1 + 9_000,
        store,
        emit,
        () => true
      )
    ).toBe(false)
    expect(store.getSettings().telemetry?.mobileOutcomes).toEqual({ lastEmittedDay: '2026-12-20' })
  })

  it('clears pending counts on opt-out and disabled launch even when sharingWasOff is already true while preserving lastEmittedDay', () => {
    const day1 = Date.UTC(2026, 11, 20, 10)
    const day2 = day1 + DAY_MS
    const store = createFakeStore({
      mobileOutcomes: {
        usageDay: '2026-12-20',
        counts: { send_success: 3 },
        lastEmittedDay: '2026-12-19'
      }
    })

    // Opt-out clears pending counts while keeping lastEmittedDay.
    const afterOptOut = telemetryWithOptIn(store.getSettings(), false, new Date(day1))
    store.updateSettings({ telemetry: afterOptOut })
    expect(store.getSettings().telemetry?.mobileOutcomes).toEqual({ lastEmittedDay: '2026-12-19' })
    expect(store.getSettings().telemetry?.sharingWasOff).toBe(true)

    // Even when sharingWasOff is ALREADY true, telemetryAtLaunch still clears lingering pending counts.
    store.updateSettings({
      telemetry: {
        ...store.getSettings().telemetry!,
        sharingWasOff: true,
        optedIn: false,
        mobileOutcomes: {
          usageDay: '2026-12-20',
          counts: { relay_connect_success: 2 },
          lastEmittedDay: '2026-12-19'
        }
      }
    })
    const launchUpdate = telemetryAtLaunch(store.getSettings(), new Date(day2))
    expect(launchUpdate).not.toBeNull()
    expect(launchUpdate?.mobileOutcomes).toEqual({ lastEmittedDay: '2026-12-19' })
    store.updateSettings({ telemetry: launchUpdate! })
    // Subsequent disabled launch with nothing pending is a no-op.
    expect(telemetryAtLaunch(store.getSettings(), new Date(day2))).toBeNull()

    // Re-enable stamps sharingResumedDay; pre-resumption days are dropped without emitting.
    const afterReEnable = telemetryWithOptIn(store.getSettings(), true, new Date(2026, 11, 22, 12))
    store.updateSettings({
      telemetry: {
        ...afterReEnable,
        mobileOutcomes: {
          usageDay: '2026-12-23',
          counts: { notification_chat_success: 1 },
          lastEmittedDay: '2026-12-19'
        }
      }
    })
    const sent: unknown[] = []
    const emit = (_name: string, row: unknown) => sent.push(row) > 0
    expect(flushMobileOutcomes(Date.UTC(2026, 11, 24, 12), store, emit, () => true)).toBe(true)
    expect(sent).toEqual([])
    expect(store.getSettings().telemetry?.mobileOutcomes).toEqual({ lastEmittedDay: '2026-12-19' })
  })

  it('caps observations at 1,000 per process before writes and rejects malformed or empty days', () => {
    const store = createFakeStore()
    let writes = 0
    const countingStore: Pick<Store, 'getSettings' | 'updateSettings'> = {
      getSettings: () => store.getSettings(),
      updateSettings: (patch) => {
        writes += 1
        return store.updateSettings(patch)
      }
    }
    const sent: unknown[] = []
    const emit = (_name: string, row: unknown) => sent.push(row) > 0
    const day1 = Date.UTC(2026, 11, 20, 12)

    for (let i = 0; i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP + 25; i++) {
      const ok = rollUpMobileOutcome(
        { feature: 'send', result: 'success' },
        day1,
        countingStore,
        emit,
        () => true
      )
      expect(ok).toBe(i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP)
    }
    expect(writes).toBe(MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP)
    expect(store.getSettings().telemetry?.mobileOutcomes?.counts?.send_success).toBe(
      MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP
    )

    // Empty and malformed daily rows are rejected by the schema and never emitted.
    expect(
      eventSchemas.mobile_outcomes_daily.safeParse({
        usage_day: '2026-12-20',
        sample_rate: MOBILE_OUTCOME_SAMPLE_RATE
      }).success
    ).toBe(false)
    expect(
      eventSchemas.mobile_outcomes_daily.safeParse({
        usage_day: '2026-12-20',
        sample_rate: MOBILE_OUTCOME_SAMPLE_RATE,
        send_success: 0
      }).success
    ).toBe(false)

    const malformedCounts: NonNullable<
      NonNullable<GlobalSettings['telemetry']>['mobileOutcomes']
    >['counts'] = { send_success: -1 }
    Reflect.set(malformedCounts, 'bogus_key', 4)
    const malformedStore = createFakeStore({
      mobileOutcomes: {
        usageDay: '2026-12-20',
        counts: malformedCounts,
        lastEmittedDay: '2026-12-19'
      }
    })
    expect(flushMobileOutcomes(day1 + DAY_MS, malformedStore, emit, () => true)).toBe(true)
    expect(sent).toEqual([])
    expect(malformedStore.getSettings().telemetry?.mobileOutcomes).toEqual({
      lastEmittedDay: '2026-12-19'
    })
  })

  it('strictly rejects unknown keys, host-only RPC features, mismatched reasons, and free-form text', () => {
    // Host-only features must never pass the phone RPC schema.
    expect(
      ReportMobileOutcomeParams.safeParse({ feature: 'pair_exchange', result: 'success' }).success
    ).toBe(false)
    expect(
      ReportMobileOutcomeParams.safeParse({
        feature: 'relay_connect',
        result: 'failure',
        reason: 'timeout'
      }).success
    ).toBe(false)

    // Extra keys, free-form text, reason on success, missing reason on failure, cross-feature reason.
    const invalidRpcPayloads: unknown[] = [
      { feature: 'send', result: 'success', extra: 1 },
      { feature: 'send', result: 'success', reason: 'rejected' },
      { feature: 'send', result: 'failure' },
      { feature: 'send', result: 'failure', reason: 'free form error message' },
      { feature: 'send', result: 'failure', reason: 'wrong_target' },
      { feature: 'notification_chat', result: 'failure', reason: 'wrong_target', chatId: 'abc' },
      { feature: 'unknown_feature', result: 'success' }
    ]
    for (const payload of invalidRpcPayloads) {
      expect(ReportMobileOutcomeParams.safeParse(payload).success).toBe(false)
      expect(mobileOutcomeCounterKey(payload)).toBeNull()
    }

    expect(
      ReportMobileOutcomeParams.safeParse({
        feature: 'switch_send',
        result: 'failure',
        reason: 'target_lost'
      }).success
    ).toBe(true)
    expect(
      mobileOutcomeCounterKey({
        feature: 'pair_exchange',
        result: 'failure',
        reason: 'exchange_failed'
      })
    ).toBe('pair_exchange_failure_exchange_failed')
  })

  it('never double-samples mobile_outcomes_daily and preserves mid-session rollover flush past PER_SESSION_CEILING', () => {
    const store = createFakeStore()
    expect(
      telemetryEventSampleRate(
        'mobile_outcomes_daily',
        {
          usage_day: '2026-12-20',
          sample_rate: MOBILE_OUTCOME_SAMPLE_RATE,
          send_success: 1
        },
        Date.UTC(2026, 11, 21, 0),
        () => store.getSettings().telemetry
      )
    ).toBe(1)

    // Exhaust the 1,000-event session ceiling across unrelated events (34 events × 30 tokens = 1,020).
    const fillerEvents: readonly EventName[] = [
      'app_opened',
      'activity_bar_position_changed',
      'app_starred_orca',
      'star_nag_outcome',
      'repo_added',
      'workspace_created',
      'workspace_create_failed',
      'agent_started',
      'agent_prompt_sent',
      'daemon_start_failed',
      'daemon_lifecycle',
      'daemon_adopted',
      'daemon_async_io_health',
      'daemon_folder_access_notice',
      'runtime_rpc_start_failed',
      'settings_changed',
      'native_chat_toggled',
      'native_chat_message_sent',
      'mobile_session_opened',
      'telemetry_opted_in',
      'telemetry_opted_out',
      'feature_wall_opened',
      'feature_wall_closed',
      'onboarding_started',
      'onboarding_completed',
      'onboarding_dismissed',
      'contextual_tour_shown',
      'contextual_tour_outcome',
      'setup_guide_opened',
      'setup_guide_closed',
      'terminal_pane_split',
      'plugin_installed',
      'settings_file_status',
      'wsl_usage_snapshot'
    ]
    let consumed = 0
    for (const name of fillerEvents) {
      for (let i = 0; i < 30 && consumed < 1_000; i++) {
        if (consumeBurstToken(name)) {
          consumed += 1
        }
      }
    }
    expect(consumed).toBe(1_000)
    expect(hasTelemetrySessionBudget()).toBe(false)
    // Daily summary flush must still obtain a burst token on mid-session UTC day rollover.
    expect(consumeBurstToken('mobile_outcomes_daily')).toBe(true)
  })

  it('disposes malformed mobileOutcomes on opt-out and disabled launch without throwing', () => {
    const day = new Date(2026, 11, 20, 12)
    const malformedCases: { raw: unknown; expected: unknown }[] = [
      { raw: null, expected: undefined },
      { raw: 'corrupt', expected: undefined },
      { raw: { counts: null }, expected: undefined },
      { raw: { lastEmittedDay: 123 }, expected: undefined },
      {
        raw: { counts: null, lastEmittedDay: '2026-12-19' },
        expected: { lastEmittedDay: '2026-12-19' }
      }
    ]

    for (const { raw, expected } of malformedCases) {
      const optOutStore = createFakeStore({ optedIn: true })
      Reflect.set(optOutStore.getSettings().telemetry!, 'mobileOutcomes', raw)
      const disabled = telemetryWithOptIn(optOutStore.getSettings(), false, day)
      optOutStore.updateSettings({ telemetry: disabled })
      expect(optOutStore.getSettings().telemetry?.optedIn).toBe(false)
      expect(optOutStore.getSettings().telemetry?.mobileOutcomes).toEqual(expected)

      const launchStore = createFakeStore({ optedIn: false, sharingWasOff: true })
      Reflect.set(launchStore.getSettings().telemetry!, 'mobileOutcomes', raw)
      const launchUpdate = telemetryAtLaunch(launchStore.getSettings(), day)
      expect(launchUpdate).not.toBeNull()
      expect(launchUpdate?.mobileOutcomes).toEqual(expected)
      launchStore.updateSettings({ telemetry: launchUpdate! })
      expect(telemetryAtLaunch(launchStore.getSettings(), day)).toBeNull()
    }
  })

  it('records at most one handshake_invalid per relay socket across queued frames while counting distinct sockets independently', () => {
    const store = createFakeStore()
    bindSession(
      store,
      () => true,
      () => true
    )
    const mobileDevice: DeviceEntry = {
      deviceId: 'mobile-1',
      name: 'Phone',
      scope: 'mobile',
      pairedAt: 1,
      lastSeenAt: 1
    }
    const fakeRegistry = {
      getDevice: vi.fn((id: string) => (id === 'mobile-1' ? mobileDevice : null))
    }
    const keypair = generateKeyPair()
    let deliverMessage: Parameters<MobileSocketTransport['onMessage']>[0] = () => {}
    const wiring = new MobileSocketWiring({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pre-hello relay error path only calls getDevice on deviceRegistry.
      deviceRegistry: fakeRegistry as unknown as DeviceRegistry,
      e2eeKeypair: {
        ...keypair,
        publicKeyB64: Buffer.from(keypair.publicKey).toString('base64')
      },
      onText: () => {},
      onBinary: () => {},
      onClose: () => {}
    })
    try {
      const metadata: MobileSocketTransportMetadata = {
        transport: 'relay',
        relayHostId: 'host-1',
        relayDeviceId: 'mobile-1',
        basisConnId: 'conn-1',
        credentialKind: 'resume'
      }
      wiring.attachTransport(
        {
          onMessage: (handler) => void (deliverMessage = handler),
          onConnectionClose: () => {},
          setClientId: () => {},
          terminateClientConnections: () => 0
        },
        () => metadata
      )
      const makeFakeSocket = () => {
        const socket = {
          OPEN: 1,
          readyState: 1,
          bufferedAmount: 0,
          send: () => {},
          // Async close transitions to CLOSING without synchronous onConnectionClose.
          close: () => void (socket.readyState = 2)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wiring only sends, closes, and reads OPEN/readyState/bufferedAmount on the socket.
        return socket as unknown as WebSocket
      }

      const ws1 = makeFakeSocket()
      deliverMessage(new Uint8Array([1, 2, 3]), () => {}, ws1)
      deliverMessage(new Uint8Array([4, 5, 6]), () => {}, ws1)
      expect(
        store.getSettings().telemetry?.mobileOutcomes?.counts
          ?.relay_connect_failure_handshake_invalid
      ).toBe(1)

      const ws2 = makeFakeSocket()
      deliverMessage(new Uint8Array([7, 8, 9]), () => {}, ws2)
      expect(
        store.getSettings().telemetry?.mobileOutcomes?.counts
          ?.relay_connect_failure_handshake_invalid
      ).toBe(2)
    } finally {
      wiring.dispose()
    }
  })

  it('skips registry lookups on opted-out, unsampled, capped, and ready paths and omits raw error text on save failure', () => {
    const metadata: MobileSocketTransportMetadata = {
      transport: 'relay',
      relayHostId: 'host-1',
      relayDeviceId: 'missing-device',
      basisConnId: 'conn-1',
      credentialKind: 'resume'
    }
    const authenticatedMobile: E2EEAuthenticatedDevice = {
      deviceId: 'mobile-1',
      scope: 'mobile',
      clientId: 'mobile-1',
      callerFingerprint: 'fp-1',
      credentialRevision: 0
    }
    const getDevice = vi.fn(() => null)
    const registry = { getDevice }

    // Opted-out host performs 0 getDevice calls.
    bindSession(
      createFakeStore(),
      () => true,
      () => false
    )
    const observed = new WeakSet<object>()
    createRelayConnectOutcomeObserver({}, observed, metadata, registry).onError('handshake_invalid')
    createRelayConnectOutcomeObserver({}, observed, metadata, registry).onReady(authenticatedMobile)
    expect(getDevice).toHaveBeenCalledTimes(0)

    // Unsampled host performs 0 getDevice calls.
    bindSession(
      createFakeStore({ installId: UNSAMPLED_ID }),
      () => true,
      () => true
    )
    createRelayConnectOutcomeObserver({}, observed, metadata, registry).onError('handshake_invalid')
    createRelayConnectOutcomeObserver({}, observed, metadata, registry).onReady(authenticatedMobile)
    expect(getDevice).toHaveBeenCalledTimes(0)

    const day = Date.UTC(2026, 11, 20, 12)
    vi.useFakeTimers()
    vi.setSystemTime(day)
    try {
      // Sampled host on ready reuses authenticated scope with 0 getDevice calls, and post-ready error is ignored.
      const sampledStore = createFakeStore()
      bindSession(
        sampledStore,
        () => true,
        () => true
      )
      const readySocket = {}
      const readyObserver = createRelayConnectOutcomeObserver(
        readySocket,
        observed,
        metadata,
        registry
      )
      readyObserver.onReady(authenticatedMobile)
      readyObserver.onError('handshake_invalid')
      expect(getDevice).toHaveBeenCalledTimes(0)
      expect(
        sampledStore.getSettings().telemetry?.mobileOutcomes?.counts?.relay_connect_success
      ).toBe(1)

      // Capped host performs 0 getDevice calls once the process budget is exhausted.
      for (let i = 1; i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP; i++) {
        expect(
          rollUpMobileOutcome(
            { feature: 'send', result: 'success' },
            day,
            sampledStore,
            () => true,
            () => true
          )
        ).toBe(true)
      }
      createRelayConnectOutcomeObserver({}, observed, metadata, registry).onError(
        'handshake_invalid'
      )
      expect(getDevice).toHaveBeenCalledTimes(0)

      // Save failure warning logs only the static message without raw exception text.
      resetMobileOutcomeRollupForSession()
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const throwingStore: Pick<Store, 'getSettings' | 'updateSettings'> = {
          getSettings: () => sampledStore.getSettings(),
          updateSettings: () => {
            throw new Error('secret-path-leak')
          }
        }
        expect(
          rollUpMobileOutcome(
            { feature: 'send', result: 'success' },
            day,
            throwingStore,
            () => true,
            () => true
          )
        ).toBe(false)
        expect(warnSpy).toHaveBeenCalledWith('[telemetry] failed to save mobile outcome counts')
        expect(warnSpy.mock.calls[0]).toHaveLength(1)
      } finally {
        warnSpy.mockRestore()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
