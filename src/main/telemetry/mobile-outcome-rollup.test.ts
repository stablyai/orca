import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PostHog } from 'posthog-node'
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
import { resolveConsent, telemetryAtLaunch, telemetryWithOptIn } from './consent'
import { telemetryEventSampleRate } from './event-sampling'
import { hasUnpersistedOptOut, runConsentTransition } from './opt-out-capture'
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
const DAY1 = Date.UTC(2026, 11, 20, 10)
const DAY2 = DAY1 + DAY_MS
const SAMPLED_ID = '07a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b'
const UNSAMPLED_ID = '08a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b'
const ENV_VARS =
  'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'.split(
    ' '
  )
const yes = () => true
const noop = () => {}
const relayMeta = (relayDeviceId: string): MobileSocketTransportMetadata => ({
  transport: 'relay',
  relayHostId: 'h1',
  relayDeviceId,
  basisConnId: 'c1',
  credentialKind: 'resume'
})
type Telemetry = NonNullable<GlobalSettings['telemetry']>
type RollupStore = Pick<Store, 'getSettings' | 'updateSettings' | 'flushPendingOrThrowAsync'>
type FakeStore = RollupStore & {
  getDurableSnapshot: () => GlobalSettings
  setFlushImpl: (fn: (commit: () => void) => Promise<void>) => void
  restoreFromDurable: () => FakeStore
}
const outcomesOf = (store: Pick<Store, 'getSettings'>) =>
  store.getSettings().telemetry?.mobileOutcomes
const setT = (store: FakeStore, telemetry: Telemetry) => store.updateSettings({ telemetry })
const mo = (usageDay: string, counts: NonNullable<Telemetry['mobileOutcomes']>['counts']) => ({
  usageDay,
  counts,
  lastEmittedDay: '2026-12-19'
})
const relayErr = (set: WeakSet<object>, id: string, reg: Pick<DeviceRegistry, 'getDevice'>) =>
  createRelayConnectOutcomeObserver({}, set, relayMeta(id), reg).onError('handshake_invalid')
const obs = (feature: string, result: string, reason?: string) =>
  reason === undefined ? { feature, result } : { feature, result, reason }
const withMutedWarn = async (fn: (spy: ReturnType<typeof vi.spyOn>) => Promise<void> | void) => {
  const spy = vi.spyOn(console, 'warn').mockImplementation(noop)
  try {
    await fn(spy)
  } finally {
    spy.mockRestore()
  }
}
function createFakeStore(overrides: Partial<Telemetry> = {}, initial?: GlobalSettings): FakeStore {
  let settings: GlobalSettings = initial
    ? structuredClone(initial)
    : {
        ...getDefaultSettings('/home'),
        telemetry: {
          optedIn: true,
          installId: SAMPLED_ID,
          existedBeforeTelemetryRelease: false,
          ...overrides
        }
      }
  let durable: GlobalSettings = structuredClone(settings)
  let flushImpl = async (doCommit: () => void): Promise<void> => doCommit()
  return {
    getSettings: () => settings,
    updateSettings: (patch) => {
      const t = patch.telemetry ? { ...settings.telemetry, ...patch.telemetry } : settings.telemetry
      return (settings = { ...settings, ...patch, ...(t ? { telemetry: t } : {}) })
    },
    flushPendingOrThrowAsync: async () =>
      flushImpl(() => void (durable = structuredClone(settings))),
    getDurableSnapshot: () => structuredClone(durable),
    setFlushImpl: (fn) => void (flushImpl = fn),
    restoreFromDurable: () => createFakeStore({}, durable)
  }
}

beforeEach(() => {
  resetMobileOutcomeRollupForSession()
  resetBurstCapsForSession()
  for (const name of ENV_VARS) {
    vi.stubEnv(name, '')
  }
})
afterEach(() => vi.unstubAllEnvs())

describe('mobile outcome rollup', () => {
  it('gates installs on the 8/256 (00-07) cohort, never double-samples, and preserves rollover flush past session ceiling', () => {
    for (const p of ['00', '01', '02', '03', '04', '05', '06', '07']) {
      expect(isInstallIdInMobileOutcomeSample(`${p}abcdef-0000-4000-8000-000000000000`)).toBe(true)
    }
    expect(isInstallIdInMobileOutcomeSample('07ABCDEF')).toBe(true)
    for (const bad of ['', null, undefined, '0', '08abcdef', '0fabcdef', 'ffabcdef', 'zzabcdef']) {
      expect(isInstallIdInMobileOutcomeSample(bad)).toBe(false)
    }
    const unsampled = createFakeStore({ installId: UNSAMPLED_ID })
    const sent: unknown[] = []
    const ok = rollUpMobileOutcome(
      obs('pair_exchange', 'success'),
      DAY1,
      unsampled,
      (_n, r) => sent.push(r) > 0,
      yes
    )
    expect([ok, outcomesOf(unsampled), sent]).toEqual([false, undefined, []])
    const sampled = createFakeStore()
    const row = {
      usage_day: '2026-12-20',
      sample_rate: MOBILE_OUTCOME_SAMPLE_RATE,
      send_success: 1
    }
    const rate = telemetryEventSampleRate(
      'mobile_outcomes_daily',
      row,
      DAY2,
      () => sampled.getSettings().telemetry
    )
    expect(rate).toBe(1)
    const isEvent = (v: string): v is EventName => Object.hasOwn(eventSchemas, v)
    for (const name of Object.keys(eventSchemas).filter(isEvent)) {
      if (name !== 'mobile_outcomes_daily') {
        for (let i = 0; i < 30 && hasTelemetrySessionBudget(); i++) {
          consumeBurstToken(name)
        }
      }
    }
    expect(hasTelemetrySessionBudget()).toBe(false)
    expect(consumeBurstToken('mobile_outcomes_daily')).toBe(true)
  })

  it('requires durable cursor flush before emitting, blocks replays from durable snapshots on restart, and handles failure/re-entry/opt-out', async () => {
    const store = createFakeStore()
    const sent: unknown[] = []
    const emit = (_n: string, row: unknown) => sent.push(row) > 0
    const roll = (s: RollupStore, o: unknown, ts: number) =>
      rollUpMobileOutcome(o, ts, s, emit, yes)
    expect(roll(store, obs('pair_exchange', 'success'), DAY1)).toBe(true)
    expect(roll(store, obs('pair_exchange', 'failure', 'ticket_window_closed'), DAY1 + 1_000)).toBe(
      true
    )
    await store.flushPendingOrThrowAsync()
    resetMobileOutcomeRollupForSession()
    const sameDay = store.restoreFromDurable()
    expect(await flushMobileOutcomes(DAY1 + 2_000, sameDay, emit, yes)).toBe(true)
    expect(sent).toEqual([])
    expect(
      roll(sameDay, obs('relay_connect', 'failure', 'registry_unavailable'), DAY1 + 3_000)
    ).toBe(true)
    expect(roll(sameDay, obs('switch_send', 'success'), DAY1 + 4_000)).toBe(true)
    await sameDay.flushPendingOrThrowAsync()
    const failing = sameDay.restoreFromDurable()
    await withMutedWarn(async (warnSpy) => {
      failing.setFlushImpl(() => Promise.reject(new Error('disk-full')))
      expect(await flushMobileOutcomes(DAY2, failing, emit, yes)).toBe(false)
      expect(sent).toEqual([])
      expect(warnSpy).toHaveBeenCalledWith('[telemetry] failed to persist mobile outcome cursor')
      expect(warnSpy.mock.calls[0]).toHaveLength(1)
    })
    const raceStore = failing.restoreFromDurable()
    const raceGate = Promise.withResolvers<void>()
    let enabled = true
    raceStore.setFlushImpl(async (commit) => void (await raceGate.promise, commit()))
    const raceFlush = flushMobileOutcomes(DAY2, raceStore, emit, () => enabled)
    expect(flushMobileOutcomes(DAY2, raceStore, emit, () => enabled)).toBe(raceFlush)
    enabled = false
    raceGate.resolve()
    expect(await raceFlush).toBe(false)
    expect(sent).toEqual([])
    const liveStore = failing.restoreFromDurable()
    const gate = Promise.withResolvers<void>()
    let flushes = 0
    let durableAtEmit: unknown = 'not-checked'
    liveStore.setFlushImpl(async (commit) => void ((flushes += 1), await gate.promise, commit()))
    const emitLive = (_n: string, row: unknown) => {
      durableAtEmit = liveStore.getDurableSnapshot().telemetry?.mobileOutcomes
      return sent.push(row) > 0
    }
    const p1 = flushMobileOutcomes(DAY2, liveStore, emitLive, yes)
    expect(flushMobileOutcomes(DAY2, liveStore, emitLive, yes)).toBe(p1)
    expect([sent, flushes]).toEqual([[], 1])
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
    expect(await flushMobileOutcomes(DAY2 + 5_000, restarted, emit, yes)).toBe(true)
    expect(await flushMobileOutcomes(DAY2 + DAY_MS, restarted, emit, yes)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(roll(restarted, obs('send', 'success'), DAY1 + 9_000)).toBe(false)
    expect(outcomesOf(restarted)).toEqual({ lastEmittedDay: '2026-12-20' })
  })

  it('preserves SDK consent order across overlapping opt-out/opt-in and surfaces failed opt-out persistence until retry succeeds', async () => {
    const sdkCalls: string[] = []
    let captures = 0
    const fakeSdk = {
      optedOut: false,
      optIn: async () => void ((fakeSdk.optedOut = false), sdkCalls.push('optIn')),
      optOut: async () => void ((fakeSdk.optedOut = true), sdkCalls.push('optOut')),
      capture: () => void (captures += 1),
      on: () => noop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the PostHog methods used by consent transitions.
    const sdk = fakeSdk as unknown as PostHog
    const hooks = {
      setPending: noop,
      startClient: async () => sdk,
      getClient: () => sdk,
      getCommon: () => null
    }
    const run = (s: FakeStore, on: boolean) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeStore implements the Store methods used by runConsentTransition.
      const store = s as unknown as Store
      return runConsentTransition(store, 'settings', on, hooks, noop)
    }
    const raceStore = createFakeStore()
    const flushStarted = Promise.withResolvers<void>()
    const releaseFlush = Promise.withResolvers<void>()
    raceStore.setFlushImpl(
      async (commit) => void (flushStarted.resolve(), await releaseFlush.promise, commit())
    )
    const off = run(raceStore, false)
    await flushStarted.promise
    await run(raceStore, true)
    releaseFlush.resolve()
    await off
    expect(raceStore.getSettings().telemetry?.optedIn).toBe(true)
    expect(fakeSdk.optedOut).toBe(false)
    expect(hasUnpersistedOptOut()).toBe(false)
    expect(sdkCalls).toEqual(['optIn'])
    const failStore = createFakeStore({ mobileOutcomes: mo('2026-12-20', { send_success: 3 }) })
    await withMutedWarn(async (warnSpy) => {
      failStore.setFlushImpl(() => Promise.reject(new Error('disk-full')))
      await expect(run(failStore, false)).rejects.toThrow('disk-full')
      expect(warnSpy).toHaveBeenCalledWith('[telemetry] failed to persist telemetry opt-out')
      expect(warnSpy.mock.calls[0]).toHaveLength(1)
      expect(fakeSdk.optedOut).toBe(true)
      expect(hasUnpersistedOptOut()).toBe(true)
      expect(failStore.getDurableSnapshot().telemetry?.optedIn).toBe(true)
      failStore.setFlushImpl(async (commit) => commit())
      await run(failStore, false)
      expect([hasUnpersistedOptOut(), fakeSdk.optedOut, captures]).toEqual([false, true, 0])
      const restarted = failStore.restoreFromDurable()
      expect(restarted.getSettings().telemetry?.optedIn).toBe(false)
      expect(outcomesOf(restarted)).toEqual({ lastEmittedDay: '2026-12-19' })
      const sent: unknown[] = []
      const on = () => resolveConsent(restarted.getSettings()).effective === 'enabled'
      await flushMobileOutcomes(DAY2, restarted, (_n, r) => sent.push(r) > 0, on)
      expect(sent).toEqual([])
    })
  })

  it('clears pending and malformed counts on opt-out and disabled launch while preserving lastEmittedDay', async () => {
    const store = createFakeStore({ mobileOutcomes: mo('2026-12-20', { send_success: 3 }) })
    setT(store, telemetryWithOptIn(store.getSettings(), false, new Date(DAY1)))
    expect(outcomesOf(store)).toEqual({ lastEmittedDay: '2026-12-19' })
    expect(store.getSettings().telemetry?.sharingWasOff).toBe(true)
    setT(store, {
      ...store.getSettings().telemetry!,
      sharingWasOff: true,
      optedIn: false,
      mobileOutcomes: mo('2026-12-20', { relay_connect_success: 2 })
    })
    const launchUpdate = telemetryAtLaunch(store.getSettings(), new Date(DAY2))
    expect(launchUpdate?.mobileOutcomes).toEqual({ lastEmittedDay: '2026-12-19' })
    setT(store, launchUpdate!)
    expect(telemetryAtLaunch(store.getSettings(), new Date(DAY2))).toBeNull()
    setT(store, {
      ...telemetryWithOptIn(store.getSettings(), true, new Date(2026, 11, 22, 12)),
      mobileOutcomes: mo('2026-12-23', { notification_chat_success: 1 })
    })
    const sent: unknown[] = []
    const ok = await flushMobileOutcomes(
      Date.UTC(2026, 11, 24, 12),
      store,
      (_n, r) => sent.push(r) > 0,
      yes
    )
    expect([ok, sent, outcomesOf(store)]).toEqual([true, [], { lastEmittedDay: '2026-12-19' }])
    const day = new Date(DAY1)
    for (const [raw, expected] of [
      [null, undefined],
      ['corrupt', undefined],
      [{ counts: null }, undefined],
      [{ lastEmittedDay: 123 }, undefined],
      [{ counts: null, lastEmittedDay: '2026-12-19' }, { lastEmittedDay: '2026-12-19' }]
    ] as const) {
      const s1 = createFakeStore({ optedIn: true })
      Reflect.set(s1.getSettings().telemetry!, 'mobileOutcomes', raw)
      setT(s1, telemetryWithOptIn(s1.getSettings(), false, day))
      expect([s1.getSettings().telemetry?.optedIn, outcomesOf(s1)]).toEqual([false, expected])
      const s2 = createFakeStore({ optedIn: false, sharingWasOff: true })
      Reflect.set(s2.getSettings().telemetry!, 'mobileOutcomes', raw)
      const next = telemetryAtLaunch(s2.getSettings(), day)
      expect(next?.mobileOutcomes).toEqual(expected)
      setT(s2, next!)
      expect(telemetryAtLaunch(s2.getSettings(), day)).toBeNull()
    }
  })

  it('caps observations at 1,000 per process and rejects malformed, unknown, host-only, and free-form payloads', async () => {
    const store = createFakeStore()
    let writes = 0
    const counting: RollupStore = {
      getSettings: () => store.getSettings(),
      updateSettings: (patch) => ((writes += 1), store.updateSettings(patch)),
      flushPendingOrThrowAsync: () => store.flushPendingOrThrowAsync()
    }
    const sent: unknown[] = []
    const emit = (_n: string, row: unknown) => sent.push(row) > 0
    for (let i = 0; i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP + 25; i++) {
      expect(rollUpMobileOutcome(obs('send', 'success'), DAY1, counting, emit, yes)).toBe(
        i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP
      )
    }
    expect([writes, outcomesOf(store)?.counts?.send_success]).toEqual([
      MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP,
      MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP
    ])
    const parseDaily = eventSchemas.mobile_outcomes_daily.safeParse
    const baseRow = { usage_day: '2026-12-20', sample_rate: MOBILE_OUTCOME_SAMPLE_RATE }
    expect([
      parseDaily(baseRow).success,
      parseDaily({ ...baseRow, send_success: 0 }).success
    ]).toEqual([false, false])
    const badCounts: NonNullable<Telemetry['mobileOutcomes']>['counts'] = { send_success: -1 }
    Reflect.set(badCounts, 'bogus_key', 4)
    const malformed = createFakeStore({ mobileOutcomes: mo('2026-12-20', badCounts) })
    expect(await flushMobileOutcomes(DAY2, malformed, emit, yes)).toBe(true)
    expect([sent, outcomesOf(malformed)]).toEqual([[], { lastEmittedDay: '2026-12-19' }])

    const parseRpc = ReportMobileOutcomeParams.safeParse
    expect(parseRpc(obs('pair_exchange', 'success')).success).toBe(false)
    expect(parseRpc(obs('relay_connect', 'failure', 'timeout')).success).toBe(false)
    for (const payload of [
      { ...obs('send', 'success'), extra: 1 },
      obs('send', 'success', 'rejected'),
      obs('send', 'failure'),
      obs('send', 'failure', 'free form error message'),
      obs('send', 'failure', 'wrong_target'),
      { ...obs('notification_chat', 'failure', 'wrong_target'), chatId: 'abc' },
      obs('unknown_feature', 'success')
    ]) {
      expect([parseRpc(payload).success, mobileOutcomeCounterKey(payload)]).toEqual([false, null])
    }
    expect(parseRpc(obs('switch_send', 'failure', 'target_lost')).success).toBe(true)
    expect(mobileOutcomeCounterKey(obs('pair_exchange', 'failure', 'exchange_failed'))).toBe(
      'pair_exchange_failure_exchange_failed'
    )
  })

  it('records at most one handshake_invalid per relay socket across queued frames while counting distinct sockets independently', () => {
    const store = createFakeStore()
    bindSession(store, yes, yes)
    const mobile: DeviceEntry = {
      deviceId: 'm1',
      name: 'Phone',
      scope: 'mobile',
      pairedAt: 1,
      lastSeenAt: 1
    }
    const kp = generateKeyPair()
    let deliver: Parameters<MobileSocketTransport['onMessage']>[0] = noop
    const wiring = new MobileSocketWiring({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pre-hello relay error path only calls getDevice on deviceRegistry.
      deviceRegistry: {
        getDevice: vi.fn((id: string) => (id === 'm1' ? mobile : null))
      } as unknown as DeviceRegistry,
      e2eeKeypair: { ...kp, publicKeyB64: Buffer.from(kp.publicKey).toString('base64') },
      onText: noop,
      onBinary: noop,
      onClose: noop
    })
    try {
      wiring.attachTransport(
        {
          onMessage: (h) => void (deliver = h),
          onConnectionClose: noop,
          setClientId: noop,
          terminateClientConnections: () => 0
        },
        () => relayMeta('m1')
      )
      const makeSocket = () => {
        const s = {
          OPEN: 1,
          readyState: 1,
          bufferedAmount: 0,
          send: noop,
          close: () => void (s.readyState = 2)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wiring only sends, closes, and reads OPEN/readyState/bufferedAmount on the socket.
        return s as unknown as WebSocket
      }
      const ws1 = makeSocket()
      deliver(new Uint8Array([1, 2, 3]), noop, ws1)
      deliver(new Uint8Array([4, 5, 6]), noop, ws1)
      expect(outcomesOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(1)
      deliver(new Uint8Array([7, 8, 9]), noop, makeSocket())
      expect(outcomesOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(2)
    } finally {
      wiring.dispose()
    }
  })

  it('visits 0 extra registry rows on repeated sampled misses and performs 0 full Map rebuilds across 100 repeat sightings at 50 and 500 devices', () => {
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
        expect([rowVisits, outcomesOf(store)]).toEqual([0, undefined])
        relayErr(observed, 'dev-0', registry)
        expect(rowVisits).toBe(0)
        expect(outcomesOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(1)

        const idx = Reflect.get(registry, 'devicesById')
        const indexNow = () => Reflect.get(registry, 'devicesById')
        expect(idx).toBeInstanceOf(Map)
        for (let i = 0; i < 100; i++) {
          registry.updateLastSeenDeferred('dev-0')
          expect(indexNow()).toBe(idx)
          expect(registry.getDevice('dev-0')).toBe(registry.listDevices()[0])
        }
        registry.flushPendingLastSeen()
        const added = registry.addDevice('Fresh Phone', 'mobile')
        expect(indexNow()).toBe(idx)
        expect(registry.getDevice(added.deviceId)?.name).toBe('Fresh Phone')
        expect(registry.setOriginClientInstance(added.deviceId, 'client-1')).toBe(true)
        expect(indexNow()).toBe(idx)
        expect(registry.getDevice(added.deviceId)?.originClientInstanceId).toBe('client-1')
        expect(registry.removeDevice(added.deviceId)).toBe(true)
        expect(indexNow()).toBe(idx)
        expect(registry.getDevice(added.deviceId)).toBeNull()
      } finally {
        removeTreeSync(dir)
      }
    }
  })

  it('skips registry lookups on opted-out, unsampled, capped, and ready paths and omits raw error text on save failure', async () => {
    const meta = relayMeta('missing')
    const auth: E2EEAuthenticatedDevice = {
      deviceId: 'm1',
      scope: 'mobile',
      clientId: 'm1',
      callerFingerprint: 'fp',
      credentialRevision: 0
    }
    const getDevice = vi.fn(() => null)
    const reg = { getDevice }
    const observed = new WeakSet<object>()
    for (const [s, on] of [
      [createFakeStore(), false],
      [createFakeStore({ installId: UNSAMPLED_ID }), true]
    ] as const) {
      bindSession(s, yes, () => on)
      relayErr(observed, 'missing', reg)
      createRelayConnectOutcomeObserver({}, observed, meta, reg).onReady(auth)
    }
    expect(getDevice).toHaveBeenCalledTimes(0)
    vi.useFakeTimers()
    vi.setSystemTime(DAY1)
    try {
      const sampled = createFakeStore()
      bindSession(sampled, yes, yes)
      const readyObs = createRelayConnectOutcomeObserver({}, observed, meta, reg)
      readyObs.onReady(auth)
      readyObs.onError('handshake_invalid')
      expect(getDevice).toHaveBeenCalledTimes(0)
      expect(outcomesOf(sampled)?.counts?.relay_connect_success).toBe(1)
      const sendOk = obs('send', 'success')
      for (let i = 1; i < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP; i++) {
        expect(rollUpMobileOutcome(sendOk, DAY1, sampled, yes, yes)).toBe(true)
      }
      relayErr(observed, 'missing', reg)
      expect(getDevice).toHaveBeenCalledTimes(0)
      resetMobileOutcomeRollupForSession()
      await withMutedWarn((warnSpy) => {
        const throwing: RollupStore = {
          getSettings: () => sampled.getSettings(),
          updateSettings: () => {
            throw new Error('secret-path-leak')
          },
          flushPendingOrThrowAsync: async () => {}
        }
        expect(rollUpMobileOutcome(sendOk, DAY1, throwing, yes, yes)).toBe(false)
        expect(warnSpy).toHaveBeenCalledWith('[telemetry] failed to save mobile outcome counts')
        expect(warnSpy.mock.calls[0]).toHaveLength(1)
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
