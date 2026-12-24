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
import type { CommonProps, EventName } from '../../shared/telemetry/telemetry-event-classification'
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
import { DeviceRegistryStore } from '../runtime/rpc/server/pairing/device-registry-store'
import { DEVICE_REGISTRY_FILENAME } from '../runtime/rpc/server/pairing/mobile-pairing-files'
import { consumeBurstToken, hasTelemetrySessionBudget, resetBurstCapsForSession } from './burst-cap'
import { resolveConsent, telemetryAtLaunch, telemetryWithOptIn } from './consent'
import { telemetryEventSampleRate } from './event-sampling'
import { hasUnpersistedOptOut, runConsentTransition } from './opt-out-capture'
import * as rollup from './mobile-outcome-rollup'

const [RATE, CAP] = [MOBILE_OUTCOME_SAMPLE_RATE, rollup.MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP]
const [DAY_MS, DAY1, DAY2] = [86_400_000, Date.UTC(2026, 11, 20, 10), Date.UTC(2026, 11, 21, 10)]
const CURSOR = { lastEmittedDay: '2026-12-19' }
const [SAMPLED_ID, UNSAMPLED_ID] = ['07', '08'].map((p) => `${p}a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b`)
const ENV_STR =
  'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'
const [yes, noop, defer] = [() => true, () => {}, () => Promise.withResolvers<void>()]
const boom = (m: string) => () => {
  throw new Error(m)
}
const relayMeta = (relayDeviceId: string): MobileSocketTransportMetadata =>
  Object.assign(
    { transport: 'relay' as const, relayHostId: 'h1', relayDeviceId },
    { basisConnId: 'c1', credentialKind: 'resume' as const }
  )
const sink = () => {
  const sent: unknown[] = []
  return { sent, emit: (_n: string, r: unknown) => sent.push(r) > 0 }
}
type Telemetry = NonNullable<GlobalSettings['telemetry']>
type RollupStore = Pick<Store, 'getSettings' | 'updateSettings' | 'flushPendingOrThrowAsync'>
type FakeStore = RollupStore &
  Pick<Store, 'notifySettingsChanged'> & {
    notified: (boolean | null | undefined)[]
    saves: number
    getDurable: () => GlobalSettings
    setFlush: (fn: (commit: () => void) => Promise<void>) => void
    setNotify: (fn: () => void) => void
    restore: () => FakeStore
  }
const tOf = (s: Pick<Store, 'getSettings'>) => s.getSettings().telemetry
const outOf = (s: Pick<Store, 'getSettings'>) => tOf(s)?.mobileOutcomes
const setT = (s: FakeStore, telemetry: Telemetry) => s.updateSettings({ telemetry })
type Counts = NonNullable<Telemetry['mobileOutcomes']>['counts']
const mo = (usageDay: string, counts: Counts) => ({ usageDay, counts, ...CURSOR })
const dev = (deviceId: string, scope: 'mobile' | 'runtime', name = 'Phone'): DeviceEntry =>
  Object.assign({ deviceId, name, scope }, { pairedAt: 1, lastSeenAt: 1 })
const relayErr = (set: WeakSet<object>, id: string, reg: Pick<DeviceRegistry, 'getDevice'>) =>
  rollup.createRelayConnectOutcomeObserver({}, set, relayMeta(id), reg).onError('handshake_invalid')
const obs = (feature: string, result: string, reason?: string) =>
  reason === undefined ? { feature, result } : { feature, result, reason }
const mutedWarn = (fn: (spy: ReturnType<typeof vi.spyOn>) => Promise<void> | void) => {
  const spy = vi.spyOn(console, 'warn').mockImplementation(noop)
  return Promise.resolve()
    .then(() => fn(spy))
    .finally(() => spy.mockRestore())
}
function mkStore(overrides: Partial<Telemetry> = {}, initial?: GlobalSettings): FakeStore {
  const base = { optedIn: true, installId: SAMPLED_ID, existedBeforeTelemetryRelease: false }
  let cur: GlobalSettings = initial
    ? structuredClone(initial)
    : { ...getDefaultSettings('/home'), telemetry: { ...base, ...overrides } }
  let durable: GlobalSettings = structuredClone(cur)
  let flushFn = async (commit: () => void): Promise<void> => commit()
  let notifyFn = noop
  const store: FakeStore = {
    notified: [],
    saves: 0,
    getSettings: () => cur,
    notifySettingsChanged: () => (notifyFn(), void store.notified.push(cur.telemetry?.optedIn)),
    updateSettings: (p, o) => {
      store.saves += 1
      const t = p.telemetry ? { ...cur.telemetry, ...p.telemetry } : cur.telemetry
      cur = { ...cur, ...p, ...(t ? { telemetry: t } : {}) }
      if (o?.notifyListeners) {
        store.notifySettingsChanged(p)
      }
      return cur
    },
    flushPendingOrThrowAsync: async () => flushFn(() => void (durable = structuredClone(cur))),
    getDurable: () => structuredClone(durable),
    setFlush: (fn) => void (flushFn = fn),
    setNotify: (fn) => void (notifyFn = fn),
    restore: () => mkStore({}, durable)
  }
  return store
}
beforeEach(() => {
  rollup.resetMobileOutcomeRollupForSession()
  resetBurstCapsForSession()
  ENV_STR.split(' ').forEach((name) => vi.stubEnv(name, ''))
})
afterEach(() => vi.unstubAllEnvs())
describe('mobile outcome rollup', () => {
  it('gates installs on 8/256 (00-07), avoids double-sampling, and preserves rollover flush past ceiling', () => {
    const inSample = rollup.isInstallIdInMobileOutcomeSample
    const good = ['00', '01', '02', '03', '04', '05', '06', '07']
    expect([good.every((p) => inSample(`${p}ab-0`)), inSample('07ABCDEF')]).toEqual([true, true])
    const badIds = ['', null, undefined, '0', '08abcdef', '0fabcdef', 'ffabcdef', 'zzabcdef']
    expect(badIds.some((bad) => inSample(bad))).toBe(false)
    const [unsampled, { sent, emit }] = [mkStore({ installId: UNSAMPLED_ID }), sink()]
    const peOk = obs('pair_exchange', 'success')
    const ok = rollup.rollUpMobileOutcome(peOk, DAY1, unsampled, emit, yes)
    expect([ok, outOf(unsampled), sent]).toEqual([false, undefined, []])
    const sampled = mkStore()
    const row = { usage_day: '2026-12-20', sample_rate: RATE, send_success: 1 }
    expect(telemetryEventSampleRate('mobile_outcomes_daily', row, DAY2, () => tOf(sampled))).toBe(1)
    const isEv = (v: string): v is EventName =>
      Object.hasOwn(eventSchemas, v) && v !== 'mobile_outcomes_daily'
    for (const name of Object.keys(eventSchemas).filter(isEv)) {
      for (let i = 0; i < 30 && hasTelemetrySessionBudget(); i++) {
        consumeBurstToken(name)
      }
    }
    expect(hasTelemetrySessionBudget()).toBe(false)
    expect(consumeBurstToken('mobile_outcomes_daily')).toBe(true)
  })
  it('requires durable cursor flush before emit, blocks restart replays, and handles failure/re-entry/opt-out', async () => {
    const [store, { sent, emit }] = [mkStore(), sink()]
    const roll = (s: RollupStore, o: unknown, ts: number) =>
      rollup.rollUpMobileOutcome(o, ts, s, emit, yes)
    const flush = (ts: number, s: RollupStore, e = emit, on = yes) =>
      rollup.flushMobileOutcomes(ts, s, e, on)
    expect(roll(store, obs('pair_exchange', 'success'), DAY1)).toBe(true)
    const closed = obs('pair_exchange', 'failure', 'ticket_window_closed')
    expect(roll(store, closed, DAY1 + 1_000)).toBe(true)
    await store.flushPendingOrThrowAsync()
    rollup.resetMobileOutcomeRollupForSession()
    const sameDay = store.restore()
    expect([await flush(DAY1 + 2_000, sameDay), sent]).toEqual([true, []])
    const regUnavail = obs('relay_connect', 'failure', 'registry_unavailable')
    expect(roll(sameDay, regUnavail, DAY1 + 3_000)).toBe(true)
    expect(roll(sameDay, obs('switch_send', 'success'), DAY1 + 4_000)).toBe(true)
    await sameDay.flushPendingOrThrowAsync()
    const failing = sameDay.restore()
    await mutedWarn(async (warn) => {
      failing.setFlush(() => Promise.reject(new Error('disk-full')))
      expect([await flush(DAY2, failing), sent]).toEqual([false, []])
      expect(warn.mock.calls).toEqual([['[telemetry] failed to persist mobile outcome cursor']])
    })
    const [race, rGate] = [failing.restore(), defer()]
    let enabled = true
    race.setFlush(async (c) => void (await rGate.promise, c()))
    const rFlush = flush(DAY2, race, emit, () => enabled)
    expect(flush(DAY2, race, emit, () => enabled)).toBe(rFlush)
    enabled = false
    rGate.resolve()
    expect([await rFlush, sent]).toEqual([false, []])
    const [live, gate] = [failing.restore(), defer()]
    let [flushes, durableAtEmit]: [number, unknown] = [0, 'not-checked']
    live.setFlush(async (c) => void ((flushes += 1), await gate.promise, c()))
    const emitLive = (_n: string, r: unknown) => (
      (durableAtEmit = live.getDurable().telemetry?.mobileOutcomes),
      sent.push(r) > 0
    )
    const p1 = flush(DAY2, live, emitLive)
    expect([flush(DAY2, live, emitLive) === p1, sent, flushes]).toEqual([true, [], 1])
    gate.resolve()
    expect([await p1, durableAtEmit]).toEqual([true, { lastEmittedDay: '2026-12-20' }])
    const r0 = { usage_day: '2026-12-20', sample_rate: RATE, pair_exchange_success: 1 }
    const rF = { pair_exchange_failure_ticket_window_closed: 1, switch_send_success: 1 }
    expect(sent).toEqual([{ ...r0, ...rF, relay_connect_failure_registry_unavailable: 1 }])
    expect(eventSchemas.mobile_outcomes_daily.safeParse(sent[0]).success).toBe(true)
    rollup.resetMobileOutcomeRollupForSession()
    const restarted = live.restore()
    const [f1, f2] = [await flush(DAY2 + 5_000, restarted), await flush(DAY2 + DAY_MS, restarted)]
    const late = roll(restarted, obs('send', 'success'), DAY1 + 9_000)
    const after = [f1, f2, sent.length, late, outOf(restarted)]
    expect(after).toEqual([true, true, 1, false, { lastEmittedDay: '2026-12-20' }])
  })
  it('sequences consent transitions, blocks silent ack during opt-out, skips stale SDK optOut, and sanitizes persist failure', async () => {
    const calls: string[] = []
    const capRef: { fn: ((p: unknown) => void) | null; msg: unknown } = { fn: null, msg: null }
    let capSeen = defer()
    let pending = false
    let startClient = async () => sdk
    let common: CommonProps | null = null
    const fakeSdk = {
      optedOut: false,
      optIn: async () => void ((fakeSdk.optedOut = false), calls.push('optIn')),
      optOut: async () => void ((fakeSdk.optedOut = true), calls.push('optOut')),
      capture: (m: unknown) => void ((capRef.msg = m), calls.push('capture'), capSeen.resolve()),
      on: (_e: string, fn: (p: unknown) => void) => (
        (capRef.fn = fn),
        () => void (capRef.fn === fn && (capRef.fn = null))
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements PostHog methods used by consent transitions.
    const sdk = fakeSdk as unknown as PostHog
    const hooks = {
      setPending: (p: boolean) => void (pending = p),
      startClient: () => startClient(),
      getClient: () => sdk,
      getCommon: () => common
    }
    type Via = 'settings' | 'first_launch_banner' | null
    const run = (s: FakeStore, on: boolean, via: Via = 'settings', ack = noop) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeStore implements Store methods used by runConsentTransition.
      runConsentTransition(s as unknown as Store, via, on, hooks, ack)
    const state = (s: FakeStore) => [tOf(s)?.optedIn, fakeSdk.optedOut, calls]
    const [race, fStart, fEnd] = [mkStore(), defer(), defer()]
    race.setFlush(async (c) => void (fStart.resolve(), await fEnd.promise, c()))
    const off = run(race, false)
    await fStart.promise
    expect(race.notified).toEqual([])
    await run(race, true)
    fEnd.resolve()
    await off
    const [a, b, c] = [state(race), race.notified, hasUnpersistedOptOut()]
    expect([a, b, c]).toEqual([[true, false, ['optIn']], [true], false])
    calls.length = 0
    const banner = mkStore({ optedIn: null, existedBeforeTelemetryRelease: true })
    const [sGate, acked] = [defer(), vi.fn()]
    startClient = async () => (await sGate.promise, sdk)
    const explicitOff = run(banner, false, 'first_launch_banner')
    expect(hasUnpersistedOptOut()).toBe(true)
    await run(banner, true, null, acked)
    expect([acked.mock.calls.length, tOf(banner)?.optedIn, calls]).toEqual([0, null, []])
    sGate.resolve()
    await explicitOff
    const bRes = [state(banner), banner.saves, banner.notified]
    expect(bRes).toEqual([[false, true, ['optOut']], 1, [false]])
    startClient = async () => sdk
    calls.length = 0
    fakeSdk.optedOut = false
    const baseC = { app_version: '1.0.0', platform: 'linux', arch: 'x64', os_release: '6.0' }
    common = { ...baseC, install_id: SAMPLED_ID, session_id: SAMPLED_ID, orca_channel: 'stable' }
    capSeen = defer()
    const enq = mkStore()
    const delayedOff = run(enq, false)
    await capSeen.promise
    await run(enq, true)
    capRef.fn?.(capRef.msg)
    await delayedOff
    expect(state(enq)).toEqual([true, false, ['capture', 'optIn']])
    common = null
    const errRe = new RegExp(`^${rollup.TELEMETRY_OPT_OUT_PERSIST_FAILED}$`)
    const permErr = boom('EACCES: open /Users/alice/private/settings.json')
    const fail = mkStore({ mobileOutcomes: mo('2026-12-20', { send_success: 3 }) })
    await mutedWarn(async (warn) => {
      const [failStart, fGate] = [defer(), defer()]
      fail.setFlush(async () => (failStart.resolve(), await fGate.promise, permErr()))
      const [p1, p2] = [run(fail, false), run(fail, false)]
      await failStart.promise
      expect([fail.saves, fail.notified, pending]).toEqual([1, [], true])
      fGate.resolve()
      await Promise.all([p1, p2].map((p) => expect(p).rejects.toThrow(errRe)))
      expect(warn.mock.calls).toEqual([['[telemetry] failed to persist telemetry opt-out']])
      const fs = [tOf(fail)?.optedIn, pending, fakeSdk.optedOut, hasUnpersistedOptOut()]
      const dur = fail.getDurable().telemetry?.optedIn
      expect([...fs, outOf(fail), dur]).toEqual([true, true, true, true, CURSOR, true])
      fail.setFlush(async (commit) => commit())
      await fail.flushPendingOrThrowAsync()
      const rolledBack = fail.restore()
      const sent: unknown[] = []
      await rollup.flushMobileOutcomes(DAY2, rolledBack, (_n, r) => sent.push(r) > 0, yes)
      expect([outOf(rolledBack), sent]).toEqual([CURSOR, []])
      calls.length = fail.notified.length = fail.saves = 0
      await Promise.all(Array.from({ length: 50 }, () => run(fail, false)))
      const after = [state(fail), fail.saves, fail.notified, pending, hasUnpersistedOptOut()]
      expect(after).toEqual([[false, true, ['optOut']], 1, [false], false, false])
      const restarted = fail.restore()
      const on = () => resolveConsent(restarted.getSettings()).effective === 'enabled'
      await rollup.flushMobileOutcomes(DAY2, restarted, (_n, r) => sent.push(r) > 0, on)
      expect([tOf(restarted)?.optedIn, sent, outOf(restarted)]).toEqual([false, [], CURSOR])
    })
    calls.length = 0
    fakeSdk.optedOut = false
    const [pubErr, pStart, pEnd] = [mkStore(), defer(), defer()]
    pubErr.setFlush(async (c) => void (pStart.resolve(), await pEnd.promise, c()))
    pubErr.setNotify(boom('renderer-closed'))
    await mutedWarn(async (warn) => {
      const pOff = run(pubErr, false)
      await pStart.promise
      expect([pubErr.saves, pubErr.notified]).toEqual([1, []])
      pEnd.resolve()
      await pOff
      expect(warn.mock.calls).toEqual([['[telemetry] failed to notify telemetry opt-out']])
    })
    pubErr.setNotify(noop)
    pubErr.updateSettings({ theme: 'dark' })
    await pubErr.flushPendingOrThrowAsync()
    const saved = [state(pubErr), pubErr.saves, pending, hasUnpersistedOptOut()]
    const want = [[false, true, ['optOut']], 2, false, false, false]
    expect([...saved, tOf(pubErr.restore())?.optedIn]).toEqual(want)
    fakeSdk.optedOut = false
    const [rb, rbAck] = [mkStore({ optedIn: null, existedBeforeTelemetryRelease: true }), vi.fn()]
    rb.setFlush(async () => permErr())
    rb.setNotify(boom('renderer-closed'))
    await mutedWarn(async (warn) => {
      await expect(run(rb, false, 'first_launch_banner')).rejects.toThrow(errRe)
      const msgs = ['persist telemetry opt-out', 'notify telemetry opt-out']
      expect(warn.mock.calls).toEqual(msgs.map((m) => [`[telemetry] failed to ${m}`]))
    })
    await run(rb, true, null, rbAck)
    const rbSt = [tOf(rb)?.optedIn, pending, fakeSdk.optedOut, hasUnpersistedOptOut()]
    expect([...rbSt, rbAck.mock.calls.length]).toEqual([null, true, true, true, 0])
    rb.setFlush(async (c) => c())
    rb.setNotify(noop)
    await run(rb, false)
    expect([tOf(rb)?.optedIn, pending, hasUnpersistedOptOut()]).toEqual([false, false, false])
  })
  it('clears pending and malformed counts on opt-out and disabled launch while preserving lastEmittedDay', async () => {
    const store = mkStore({ mobileOutcomes: mo('2026-12-20', { send_success: 3 }) })
    setT(store, telemetryWithOptIn(store.getSettings(), false, new Date(DAY1)))
    expect([outOf(store), tOf(store)?.sharingWasOff]).toEqual([CURSOR, true])
    const prevDay = mo('2026-12-20', { relay_connect_success: 2 })
    setT(store, { ...tOf(store)!, sharingWasOff: true, optedIn: false, mobileOutcomes: prevDay })
    const launch = telemetryAtLaunch(store.getSettings(), new Date(DAY2))
    setT(store, launch!)
    const recheck = telemetryAtLaunch(store.getSettings(), new Date(DAY2))
    expect([launch?.mobileOutcomes, recheck]).toEqual([CURSOR, null])
    setT(store, {
      ...telemetryWithOptIn(store.getSettings(), true, new Date(2026, 11, 22, 12)),
      mobileOutcomes: mo('2026-12-23', { notification_chat_success: 1 })
    })
    const { sent, emit } = sink()
    const ok = await rollup.flushMobileOutcomes(Date.UTC(2026, 11, 24, 12), store, emit, yes)
    expect([ok, sent, outOf(store)]).toEqual([true, [], { lastEmittedDay: '2026-12-19' }])
    const day = new Date(DAY1)
    const badMo: [unknown, unknown][] = [
      ...[null, 'corrupt', { counts: null }, { lastEmittedDay: 123 }].map(
        (r): [unknown, unknown] => [r, undefined]
      ),
      [{ counts: null, ...CURSOR }, CURSOR]
    ]
    for (const [raw, expected] of badMo) {
      const [s1, s2] = [mkStore(), mkStore({ optedIn: false, sharingWasOff: true })]
      Reflect.set(tOf(s1)!, 'mobileOutcomes', raw)
      setT(s1, telemetryWithOptIn(s1.getSettings(), false, day))
      expect([tOf(s1)?.optedIn, outOf(s1)]).toEqual([false, expected])
      Reflect.set(tOf(s2)!, 'mobileOutcomes', raw)
      const next = telemetryAtLaunch(s2.getSettings(), day)
      expect(next?.mobileOutcomes).toEqual(expected)
      setT(s2, next!)
      expect(telemetryAtLaunch(s2.getSettings(), day)).toBeNull()
    }
  })
  it('caps observations at 1,000 per process and rejects malformed, unknown, host-only, and free-form payloads', async () => {
    const [store, { sent, emit }] = [mkStore(), sink()]
    const sendOk = obs('send', 'success')
    for (let i = 0; i < CAP + 25; i++) {
      expect(rollup.rollUpMobileOutcome(sendOk, DAY1, store, emit, yes)).toBe(i < CAP)
    }
    expect([store.saves, outOf(store)?.counts?.send_success]).toEqual([CAP, CAP])
    expect(rollup.rollUpMobileOutcome(sendOk, DAY2, store, emit, yes)).toBe(false)
    expect(outOf(store)).toEqual({ lastEmittedDay: '2026-12-20' })
    await rollup.flushMobileOutcomes(DAY2, store, emit, yes)
    expect(sent).toEqual([{ usage_day: '2026-12-20', sample_rate: RATE, send_success: CAP }])
    sent.length = 0
    const parseDaily = eventSchemas.mobile_outcomes_daily.safeParse
    const baseRow = { usage_day: '2026-12-20', sample_rate: MOBILE_OUTCOME_SAMPLE_RATE }
    const dRes = [parseDaily(baseRow).success, parseDaily({ ...baseRow, send_success: 0 }).success]
    expect(dRes).toEqual([false, false])
    const badCounts: NonNullable<Telemetry['mobileOutcomes']>['counts'] = { send_success: -1 }
    Reflect.set(badCounts, 'bogus_key', 4)
    const malformed = mkStore({ mobileOutcomes: mo('2026-12-20', badCounts) })
    expect(await rollup.flushMobileOutcomes(DAY2, malformed, emit, yes)).toBe(true)
    expect([sent, outOf(malformed)]).toEqual([[], { lastEmittedDay: '2026-12-19' }])
    const parseRpc = ReportMobileOutcomeParams.safeParse
    const hostOnly = [obs('pair_exchange', 'success'), obs('relay_connect', 'failure', 'timeout')]
    expect(hostOnly.map((o) => parseRpc(o).success)).toEqual([false, false])
    const keyOf = rollup.mobileOutcomeCounterKey
    for (const payload of [
      { ...sendOk, extra: 1 },
      obs('send', 'success', 'rejected'),
      obs('send', 'failure'),
      obs('send', 'failure', 'free form error message'),
      obs('send', 'failure', 'wrong_target'),
      { ...obs('notification_chat', 'failure', 'wrong_target'), chatId: 'abc' },
      obs('unknown_feature', 'success')
    ]) {
      expect([parseRpc(payload).success, keyOf(payload)]).toEqual([false, null])
    }
    const ex = 'pair_exchange_failure_exchange_failed'
    expect(parseRpc(obs('switch_send', 'failure', 'target_lost')).success).toBe(true)
    expect(keyOf(obs('pair_exchange', 'failure', 'exchange_failed'))).toBe(ex)
  })
  it('dedupes relay socket frames and skips lookups on opted-out, unsampled, capped, ready, and failing save paths', async () => {
    const [store, mobile, kp] = [mkStore(), dev('m1', 'mobile'), generateKeyPair()]
    rollup.bindSession(store, yes, yes)
    let deliver: Parameters<MobileSocketTransport['onMessage']>[0] = noop
    const getMobile = vi.fn((id: string) => (id === 'm1' ? mobile : null))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pre-hello relay error path only calls getDevice.
    const deviceRegistry = { getDevice: getMobile } as unknown as DeviceRegistry
    const e2eeKeypair = { ...kp, publicKeyB64: Buffer.from(kp.publicKey).toString('base64') }
    const cbs = { onText: noop, onBinary: noop, onClose: noop }
    const wiring = new MobileSocketWiring({ deviceRegistry, e2eeKeypair, ...cbs })
    try {
      const transport: MobileSocketTransport = {
        onMessage: (h) => void (deliver = h),
        onConnectionClose: noop,
        setClientId: noop,
        terminateClientConnections: () => 0
      }
      wiring.attachTransport(transport, () => relayMeta('m1'))
      const mkWs = () => {
        const s = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: noop, close: noop }
        s.close = () => void (s.readyState = 2)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wiring only uses OPEN/readyState/bufferedAmount/send/close.
        return s as unknown as WebSocket
      }
      const ws1 = mkWs()
      deliver(new Uint8Array([1, 2, 3]), noop, ws1)
      deliver(new Uint8Array([4, 5, 6]), noop, ws1)
      expect(outOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(1)
      deliver(new Uint8Array([7, 8, 9]), noop, mkWs())
      expect(outOf(store)?.counts?.relay_connect_failure_handshake_invalid).toBe(2)
    } finally {
      wiring.dispose()
    }
    const [meta, getDevice, observed] = [relayMeta('missing'), vi.fn(() => null), new WeakSet()]
    const reg = { getDevice }
    const mkObs = () => rollup.createRelayConnectOutcomeObserver({}, observed, meta, reg)
    const auth: E2EEAuthenticatedDevice = Object.assign(
      { deviceId: 'm1', scope: 'mobile' as const, clientId: 'm1' },
      { callerFingerprint: 'fp', credentialRevision: 0 }
    )
    for (const [s, on] of [
      [mkStore(), false],
      [mkStore({ installId: UNSAMPLED_ID }), true]
    ] as const) {
      rollup.bindSession(s, yes, () => on)
      relayErr(observed, 'missing', reg)
      mkObs().onReady(auth)
    }
    expect(getDevice).toHaveBeenCalledTimes(0)
    vi.useFakeTimers().setSystemTime(DAY1)
    try {
      const [sampled, { sent, emit }] = [mkStore(), sink()]
      rollup.bindSession(sampled, emit, yes)
      const readyObs = mkObs()
      readyObs.onReady(auth)
      readyObs.onError('handshake_invalid')
      const rHit = [getDevice.mock.calls.length, outOf(sampled)?.counts?.relay_connect_success]
      expect(rHit).toEqual([0, 1])
      for (let i = 1; i < CAP; i++) {
        mkObs().onReady(auth)
      }
      relayErr(observed, 'missing', reg)
      expect([getDevice.mock.calls.length, sent]).toEqual([0, []])
      vi.setSystemTime(DAY2)
      relayErr(observed, 'missing', reg)
      mkObs().onReady(auth)
      expect(outOf(sampled)).toEqual({ lastEmittedDay: '2026-12-20' })
      await rollup.flush(DAY2)
      const r1 = { usage_day: '2026-12-20', sample_rate: RATE, relay_connect_success: CAP }
      expect([getDevice.mock.calls.length, sent]).toEqual([0, [r1]])
      setT(sampled, { ...tOf(sampled)!, mobileOutcomes: mo('2026-12-21', { send_success: 1 }) })
      vi.setSystemTime(DAY2 + DAY_MS)
      mkObs().onReady(auth)
      expect(outOf(sampled)).toEqual({ lastEmittedDay: '2026-12-21' })
      await rollup.flush(DAY2 + DAY_MS)
      const r2 = { usage_day: '2026-12-21', sample_rate: RATE, send_success: 1 }
      expect([getDevice.mock.calls.length, sent]).toEqual([0, [r1, r2]])
      rollup.resetMobileOutcomeRollupForSession()
      await mutedWarn((warn) => {
        const bad: RollupStore = { ...mkStore(), updateSettings: boom('secret') }
        expect(rollup.rollUpMobileOutcome(obs('send', 'success'), DAY1, bad, yes, yes)).toBe(false)
        expect(warn.mock.calls).toEqual([['[telemetry] failed to save mobile outcome counts']])
      })
    } finally {
      vi.useRealTimers()
    }
  })
  it('visits 0 extra rows on misses and performs 0 extra array reads and 0 Map rebuilds across 100 sightings at 50 and 500 devices', () => {
    for (const width of [50, 500]) {
      const dir = mkdtempSync(join(tmpdir(), `orca-registry-o1-${width}-`))
      try {
        const rows = Array.from({ length: width }, (_, i) =>
          dev(`dev-${i}`, i === width - 1 ? 'runtime' : 'mobile', `Device ${i}`)
        )
        writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), JSON.stringify(rows))
        const registry = new DeviceRegistry(dir)
        let rowVisits = 0
        for (const row of registry.listDevices()) {
          const id = row.deviceId
          const prop = { get: () => ((rowVisits += 1), id), enumerable: true, configurable: true }
          Object.defineProperty(row, 'deviceId', prop)
        }
        const store = mkStore()
        rollup.bindSession(store, yes, yes)
        const observed = new WeakSet<object>()
        for (let i = 0; i < 40; i++) {
          relayErr(observed, `missing-${i}`, registry)
          relayErr(observed, `dev-${width - 1}`, registry)
        }
        expect([rowVisits, outOf(store)]).toEqual([0, undefined])
        relayErr(observed, 'dev-0', registry)
        const hit = [rowVisits, outOf(store)?.counts?.relay_connect_failure_handshake_invalid]
        expect(hit).toEqual([0, 1])
        const idx: unknown = Reflect.get(registry, 'devicesById')
        if (!(idx instanceof Map)) {
          throw new Error('expected Map')
        }
        let setterCalls = 0
        const desc = Object.getOwnPropertyDescriptor(DeviceRegistryStore.prototype, 'devices')!
        const set = (v: DeviceEntry[]) => ((setterCalls += 1), desc.set?.call(registry, v))
        Object.defineProperty(registry, 'devices', { ...desc, set })
        const mapSetSpy = vi.spyOn(idx, 'set')
        let arrayReads = 0
        const get = (t: DeviceEntry[], p: string | symbol, r: unknown) => (
          typeof p === 'string' && /^\d+$/.test(p) && (arrayReads += 1),
          Reflect.get(t, p, r)
        )
        rowVisits = 0
        try {
          for (let i = 0; i < 100; i++) {
            const list = Reflect.get(registry, 'deviceList')
            Reflect.set(registry, 'deviceList', new Proxy(list, { get }))
            registry.updateLastSeenDeferred('dev-0')
            expect(Reflect.get(registry, 'devicesById')).toBe(idx)
            expect(registry.getDevice('dev-0')).toBe(registry.listDevices()[0])
          }
          expect([setterCalls, mapSetSpy.mock.calls.length]).toEqual([0, 100])
          expect([arrayReads - 100 * width, rowVisits]).toEqual([0, 2])
        } finally {
          Reflect.deleteProperty(registry, 'devices')
          mapSetSpy.mockRestore()
        }
        registry.flushPendingLastSeen()
        const id = registry.addDevice('Fresh Phone', 'mobile').deviceId
        const okOrigin = registry.setOriginClientInstance(id, 'client-1')
        const row = registry.getDevice(id)
        const res = [row?.name, okOrigin, row?.originClientInstanceId, registry.removeDevice(id)]
        const want = ['Fresh Phone', true, 'client-1', true, null]
        expect([...res, registry.getDevice(id)]).toEqual(want)
      } finally {
        removeTreeSync(dir)
      }
    }
  })
})
