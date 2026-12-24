import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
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
import { DeviceRegistry } from '../runtime/rpc/server/pairing/device-registry'
import { DEVICE_REGISTRY_FILENAME } from '../runtime/rpc/server/pairing/mobile-pairing-files'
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
const CONSENT_ENV_VARS =
  'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'.split(
    ' '
  )
const yes = () => true
const relayMeta = (relayDeviceId: string): MobileSocketTransportMetadata => ({
  transport: 'relay',
  relayHostId: 'host-1',
  relayDeviceId,
  basisConnId: 'conn-1',
  credentialKind: 'resume'
})

type RollupStore = Pick<Store, 'getSettings' | 'updateSettings' | 'flushPendingOrThrowAsync'>
type FakeStore = RollupStore & {
  getDurableSnapshot: () => GlobalSettings
  setFlushImpl: (fn: (commit: () => void) => Promise<void>) => void
  restoreFromDurable: () => FakeStore
}

const outcomesOf = (store: Pick<Store, 'getSettings'>) =>
  store.getSettings().telemetry?.mobileOutcomes
const relayErr = (set: WeakSet<object>, id: string, reg: Pick<DeviceRegistry, 'getDevice'>) =>
  createRelayConnectOutcomeObserver({}, set, relayMeta(id), reg).onError('handshake_invalid')

function createFakeStore(
  telemetryOverrides: Partial<NonNullable<GlobalSettings['telemetry']>> = {},
  initialSettings?: GlobalSettings
): FakeStore {
  let settings: GlobalSettings = initialSettings
    ? structuredClone(initialSettings)
    : {
        ...getDefaultSettings('/home'),
        telemetry: {
          optedIn: true,
          installId: SAMPLED_ID,
          existedBeforeTelemetryRelease: false,
          ...telemetryOverrides
        }
      }
  let durable: GlobalSettings = structuredClone(settings)
  const commit = () => {
    durable = structuredClone(settings)
  }
  let flushImpl = async (doCommit: () => void): Promise<void> => doCommit()
  return {
    getSettings: () => settings,
    updateSettings: (patch) => {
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
    },
    flushPendingOrThrowAsync: async () => flushImpl(commit),
    getDurableSnapshot: () => structuredClone(durable),
    setFlushImpl: (fn) => void (flushImpl = fn),
    restoreFromDurable: () => createFakeStore({}, durable)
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
    const unsampled = createFakeStore({ installId: UNSAMPLED_ID })
    const sent: unknown[] = []
    const emit = (_name: string, row: unknown) => sent.push(row) > 0
    const ok = rollUpMobileOutcome(
      { feature: 'pair_exchange', result: 'success' },
      Date.UTC(2026, 11, 20, 12),
      unsampled,
      emit,
      yes
    )
    expect(ok).toBe(false)
    expect(outcomesOf(unsampled)).toBeUndefined()
    expect(sent).toEqual([])
  })

  it('requires durable cursor flush before emitting, blocks replays from durable snapshots on restart, and handles failure/re-entry/opt-out', async () => {
    const store = createFakeStore()
    const sent: unknown[] = []
    const emit = (_name: string, row: unknown) => sent.push(row) > 0
    const day1 = Date.UTC(2026, 11, 20, 10)
    const day2 = day1 + DAY_MS
    const roll = (s: RollupStore, obs: unknown, ts: number) =>
      rollUpMobileOutcome(obs, ts, s, emit, yes)

    expect(roll(store, { feature: 'pair_exchange', result: 'success' }, day1)).toBe(true)
    expect(
      roll(
        store,
        { feature: 'pair_exchange', result: 'failure', reason: 'ticket_window_closed' },
        day1 + 1_000
      )
    ).toBe(true)
    await store.flushPendingOrThrowAsync()

    // Same-day restart from durable snapshot keeps unfinished day intact without emitting.
    resetMobileOutcomeRollupForSession()
    const sameDay = store.restoreFromDurable()
    expect(await flushMobileOutcomes(day1 + 2_000, sameDay, emit, yes)).toBe(true)
    expect(sent).toEqual([])
    expect(
      roll(
        sameDay,
        { feature: 'relay_connect', result: 'failure', reason: 'registry_unavailable' },
        day1 + 3_000
      )
    ).toBe(true)
    expect(roll(sameDay, { feature: 'switch_send', result: 'success' }, day1 + 4_000)).toBe(true)
    await sameDay.flushPendingOrThrowAsync()

    // (a) Save failure / crash before flush completes must NOT emit; durable snapshot keeps pending day.
    const failing = sameDay.restoreFromDurable()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      failing.setFlushImpl(async () => {
        throw new Error('disk-full')
      })
      expect(await flushMobileOutcomes(day2, failing, emit, yes)).toBe(false)
      expect(sent).toEqual([])
      expect(warnSpy).toHaveBeenCalledWith('[telemetry] failed to persist mobile outcome cursor')
      expect(warnSpy.mock.calls[0]).toHaveLength(1)
    } finally {
      warnSpy.mockRestore()
    }

    // Disabling telemetry while async save is in flight suppresses emit; re-entrant flush coalesces.
    const raceStore = failing.restoreFromDurable()
    const raceGate = Promise.withResolvers<void>()
    let enabled = true
    raceStore.setFlushImpl(async (commit) => {
      await raceGate.promise
      commit()
    })
    const raceFlush = flushMobileOutcomes(day2, raceStore, emit, () => enabled)
    expect(flushMobileOutcomes(day2, raceStore, emit, () => enabled)).toBe(raceFlush)
    enabled = false
    raceGate.resolve()
    expect(await raceFlush).toBe(false)
    expect(sent).toEqual([])

    // (b) Once durable save completes and emit runs, restoring from durable snapshot never replays.
    const liveStore = failing.restoreFromDurable()
    const gate = Promise.withResolvers<void>()
    let flushes = 0
    let durableAtEmit: unknown = 'not-checked'
    liveStore.setFlushImpl(async (commit) => {
      flushes += 1
      await gate.promise
      commit()
    })
    const emitLive = (_name: string, row: unknown) => {
      durableAtEmit = liveStore.getDurableSnapshot().telemetry?.mobileOutcomes
      sent.push(row)
      return true
    }
    const p1 = flushMobileOutcomes(day2, liveStore, emitLive, yes)
    expect(flushMobileOutcomes(day2, liveStore, emitLive, yes)).toBe(p1)
    expect(sent).toEqual([])
    expect(flushes).toBe(1)
    gate.resolve()
    expect(await p1).toBe(true)
    expect(durableAtEmit).toEqual({ lastEmittedDay: '2026-12-20' })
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

    resetMobileOutcomeRollupForSession()
    const restarted = liveStore.restoreFromDurable()
    expect(await flushMobileOutcomes(day2 + 5_000, restarted, emit, yes)).toBe(true)
    expect(await flushMobileOutcomes(day2 + DAY_MS, restarted, emit, yes)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(roll(restarted, { feature: 'send', result: 'success' }, day1 + 9_000)).toBe(false)
    expect(outcomesOf(restarted)).toEqual({ lastEmittedDay: '2026-12-20' })
  })

  it('clears pending counts on opt-out and disabled launch even when sharingWasOff is already true while preserving lastEmittedDay', async () => {
    const day1 = Date.UTC(2026, 11, 20, 10)
    const store = createFakeStore({
      mobileOutcomes: {
        usageDay: '2026-12-20',
        counts: { send_success: 3 },
        lastEmittedDay: '2026-12-19'
      }
    })
    store.updateSettings({
      telemetry: telemetryWithOptIn(store.getSettings(), false, new Date(day1))
    })
    expect(outcomesOf(store)).toEqual({ lastEmittedDay: '2026-12-19' })
    expect(store.getSettings().telemetry?.sharingWasOff).toBe(true)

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
    const launchUpdate = telemetryAtLaunch(store.getSettings(), new Date(day1 + DAY_MS))
    expect(launchUpdate?.mobileOutcomes).toEqual({ lastEmittedDay: '2026-12-19' })
    store.updateSettings({ telemetry: launchUpdate! })
    expect(telemetryAtLaunch(store.getSettings(), new Date(day1 + DAY_MS))).toBeNull()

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
    expect(
      await flushMobileOutcomes(Date.UTC(2026, 11, 24, 12), store, (_n, r) => sent.push(r) > 0, yes)
    ).toBe(true)
    expect(sent).toEqual([])
    expect(outcomesOf(store)).toEqual({ lastEmittedDay: '2026-12-19' })
  })

  it('caps observations at 1,000 per process before writes and rejects malformed or empty days', async () => {
    const store = createFakeStore()
    let writes = 0
    const counting: RollupStore = {
      getSettings: () => store.getSettings(),
      updateSettings: (patch) => {
        writes += 1
        return store.updateSettings(patch)
      },
      flushPendingOrThrowAsync: () => store.flushPendingOrThrowAsync()
    }
    const sent: unknown[] = []
    const emit = (_name: string, row: unknown) => sent.push(row) > 0
    const day1 = Date.UTC(2026, 11, 20, 12)
    for (let i = 0; i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP + 25; i++) {
      expect(
        rollUpMobileOutcome({ feature: 'send', result: 'success' }, day1, counting, emit, yes)
      ).toBe(i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP)
    }
    expect(writes).toBe(MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP)
    expect(outcomesOf(store)?.counts?.send_success).toBe(MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP)
    const parse = eventSchemas.mobile_outcomes_daily.safeParse
    expect(
      parse({ usage_day: '2026-12-20', sample_rate: MOBILE_OUTCOME_SAMPLE_RATE }).success
    ).toBe(false)
    expect(
      parse({ usage_day: '2026-12-20', sample_rate: MOBILE_OUTCOME_SAMPLE_RATE, send_success: 0 })
        .success
    ).toBe(false)

    const badCounts: NonNullable<
      NonNullable<GlobalSettings['telemetry']>['mobileOutcomes']
    >['counts'] = { send_success: -1 }
    Reflect.set(badCounts, 'bogus_key', 4)
    const malformed = createFakeStore({
      mobileOutcomes: { usageDay: '2026-12-20', counts: badCounts, lastEmittedDay: '2026-12-19' }
    })
    expect(await flushMobileOutcomes(day1 + DAY_MS, malformed, emit, yes)).toBe(true)
    expect(sent).toEqual([])
    expect(outcomesOf(malformed)).toEqual({ lastEmittedDay: '2026-12-19' })
  })

  it('strictly rejects unknown keys, host-only RPC features, mismatched reasons, and free-form text', () => {
    const parse = ReportMobileOutcomeParams.safeParse
    expect(parse({ feature: 'pair_exchange', result: 'success' }).success).toBe(false)
    expect(parse({ feature: 'relay_connect', result: 'failure', reason: 'timeout' }).success).toBe(
      false
    )
    for (const payload of [
      { feature: 'send', result: 'success', extra: 1 },
      { feature: 'send', result: 'success', reason: 'rejected' },
      { feature: 'send', result: 'failure' },
      { feature: 'send', result: 'failure', reason: 'free form error message' },
      { feature: 'send', result: 'failure', reason: 'wrong_target' },
      { feature: 'notification_chat', result: 'failure', reason: 'wrong_target', chatId: 'abc' },
      { feature: 'unknown_feature', result: 'success' }
    ]) {
      expect(parse(payload).success).toBe(false)
      expect(mobileOutcomeCounterKey(payload)).toBeNull()
    }
    expect(
      parse({ feature: 'switch_send', result: 'failure', reason: 'target_lost' }).success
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
        { usage_day: '2026-12-20', sample_rate: MOBILE_OUTCOME_SAMPLE_RATE, send_success: 1 },
        Date.UTC(2026, 11, 21, 0),
        () => store.getSettings().telemetry
      )
    ).toBe(1)
    const isEventName = (value: string): value is EventName => Object.hasOwn(eventSchemas, value)
    for (const name of Object.keys(eventSchemas).filter(isEventName)) {
      if (name === 'mobile_outcomes_daily') {
        continue
      }
      for (let i = 0; i < 30 && hasTelemetrySessionBudget(); i++) {
        consumeBurstToken(name)
      }
    }
    expect(hasTelemetrySessionBudget()).toBe(false)
    expect(consumeBurstToken('mobile_outcomes_daily')).toBe(true)
  })

  it('disposes malformed mobileOutcomes on opt-out and disabled launch without throwing', () => {
    const day = new Date(2026, 11, 20, 12)
    for (const { raw, expected } of [
      { raw: null, expected: undefined },
      { raw: 'corrupt', expected: undefined },
      { raw: { counts: null }, expected: undefined },
      { raw: { lastEmittedDay: 123 }, expected: undefined },
      {
        raw: { counts: null, lastEmittedDay: '2026-12-19' },
        expected: { lastEmittedDay: '2026-12-19' }
      }
    ]) {
      const optOutStore = createFakeStore({ optedIn: true })
      Reflect.set(optOutStore.getSettings().telemetry!, 'mobileOutcomes', raw)
      optOutStore.updateSettings({
        telemetry: telemetryWithOptIn(optOutStore.getSettings(), false, day)
      })
      expect(optOutStore.getSettings().telemetry?.optedIn).toBe(false)
      expect(outcomesOf(optOutStore)).toEqual(expected)

      const launchStore = createFakeStore({ optedIn: false, sharingWasOff: true })
      Reflect.set(launchStore.getSettings().telemetry!, 'mobileOutcomes', raw)
      const launchUpdate = telemetryAtLaunch(launchStore.getSettings(), day)
      expect(launchUpdate?.mobileOutcomes).toEqual(expected)
      launchStore.updateSettings({ telemetry: launchUpdate! })
      expect(telemetryAtLaunch(launchStore.getSettings(), day)).toBeNull()
    }
  })

  it('records at most one handshake_invalid per relay socket across queued frames while counting distinct sockets independently', () => {
    const store = createFakeStore()
    bindSession(store, yes, yes)
    const mobileDevice: DeviceEntry = {
      deviceId: 'mobile-1',
      name: 'Phone',
      scope: 'mobile',
      pairedAt: 1,
      lastSeenAt: 1
    }
    const keypair = generateKeyPair()
    let deliverMessage: Parameters<MobileSocketTransport['onMessage']>[0] = () => {}
    const wiring = new MobileSocketWiring({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pre-hello relay error path only calls getDevice on deviceRegistry.
      deviceRegistry: {
        getDevice: vi.fn((id: string) => (id === 'mobile-1' ? mobileDevice : null))
      } as unknown as DeviceRegistry,
      e2eeKeypair: { ...keypair, publicKeyB64: Buffer.from(keypair.publicKey).toString('base64') },
      onText: () => {},
      onBinary: () => {},
      onClose: () => {}
    })
    try {
      wiring.attachTransport(
        {
          onMessage: (h) => void (deliverMessage = h),
          onConnectionClose: () => {},
          setClientId: () => {},
          terminateClientConnections: () => 0
        },
        () => relayMeta('mobile-1')
      )
      const makeSocket = () => {
        const s = {
          OPEN: 1,
          readyState: 1,
          bufferedAmount: 0,
          send: () => {},
          close: () => void (s.readyState = 2)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wiring only sends, closes, and reads OPEN/readyState/bufferedAmount on the socket.
        return s as unknown as WebSocket
      }
      const ws1 = makeSocket()
      deliverMessage(new Uint8Array([1, 2, 3]), () => {}, ws1)
      deliverMessage(new Uint8Array([4, 5, 6]), () => {}, ws1)
      expect(outcomesOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(1)
      deliverMessage(new Uint8Array([7, 8, 9]), () => {}, makeSocket())
      expect(outcomesOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(2)
    } finally {
      wiring.dispose()
    }
  })

  it('visits 0 extra registry rows on repeated sampled misses and last-row rejects at 50 and 500 devices, keeps index synced, and still records valid outcomes', () => {
    for (const width of [50, 500]) {
      const dir = mkdtempSync(join(tmpdir(), `orca-registry-o1-${width}-`))
      try {
        const rows = Array.from({ length: width }, (_, index) => ({
          deviceId: `dev-${index}`,
          name: `Device ${index}`,
          scope: index === width - 1 ? ('runtime' as const) : ('mobile' as const),
          pairedAt: 1,
          lastSeenAt: 1
        }))
        writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), JSON.stringify(rows))
        const registry = new DeviceRegistry(dir)
        let rowVisits = 0
        for (const row of registry.listDevices()) {
          const id = row.deviceId
          Object.defineProperty(row, 'deviceId', {
            get: () => ((rowVisits += 1), id),
            enumerable: true,
            configurable: true
          })
        }
        const store = createFakeStore()
        bindSession(store, yes, yes)
        const observed = new WeakSet<object>()
        for (let i = 0; i < 40; i++) {
          relayErr(observed, `missing-${i}`, registry)
          relayErr(observed, `dev-${width - 1}`, registry)
        }
        expect(rowVisits).toBe(0)
        expect(outcomesOf(store)).toBeUndefined()

        relayErr(observed, 'dev-0', registry)
        expect(rowVisits).toBe(0)
        expect(outcomesOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(1)

        const added = registry.addDevice('Fresh Phone', 'mobile')
        expect(registry.getDevice(added.deviceId)?.name).toBe('Fresh Phone')
        expect(registry.setOriginClientInstance(added.deviceId, 'client-1')).toBe(true)
        expect(registry.getDevice(added.deviceId)?.originClientInstanceId).toBe('client-1')
        expect(registry.removeDevice(added.deviceId)).toBe(true)
        expect(registry.getDevice(added.deviceId)).toBeNull()
      } finally {
        removeTreeSync(dir)
      }
    }
  })

  it('skips registry lookups on opted-out, unsampled, capped, and ready paths and omits raw error text on save failure', () => {
    const metadata = relayMeta('missing-device')
    const authMobile: E2EEAuthenticatedDevice = {
      deviceId: 'mobile-1',
      scope: 'mobile',
      clientId: 'mobile-1',
      callerFingerprint: 'fp-1',
      credentialRevision: 0
    }
    const getDevice = vi.fn(() => null)
    const registry = { getDevice }
    const observed = new WeakSet<object>()

    for (const [store, enabled] of [
      [createFakeStore(), false],
      [createFakeStore({ installId: UNSAMPLED_ID }), true]
    ] as const) {
      bindSession(store, yes, () => enabled)
      relayErr(observed, 'missing-device', registry)
      createRelayConnectOutcomeObserver({}, observed, metadata, registry).onReady(authMobile)
    }
    expect(getDevice).toHaveBeenCalledTimes(0)

    const day = Date.UTC(2026, 11, 20, 12)
    vi.useFakeTimers()
    vi.setSystemTime(day)
    try {
      const sampled = createFakeStore()
      bindSession(sampled, yes, yes)
      const readyObserver = createRelayConnectOutcomeObserver({}, observed, metadata, registry)
      readyObserver.onReady(authMobile)
      readyObserver.onError('handshake_invalid')
      expect(getDevice).toHaveBeenCalledTimes(0)
      expect(outcomesOf(sampled)?.counts?.relay_connect_success).toBe(1)

      for (let i = 1; i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP; i++) {
        expect(
          rollUpMobileOutcome({ feature: 'send', result: 'success' }, day, sampled, yes, yes)
        ).toBe(true)
      }
      relayErr(observed, 'missing-device', registry)
      expect(getDevice).toHaveBeenCalledTimes(0)

      resetMobileOutcomeRollupForSession()
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const throwing: RollupStore = {
          getSettings: () => sampled.getSettings(),
          updateSettings: () => {
            throw new Error('secret-path-leak')
          },
          flushPendingOrThrowAsync: async () => {}
        }
        expect(
          rollUpMobileOutcome({ feature: 'send', result: 'success' }, day, throwing, yes, yes)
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
