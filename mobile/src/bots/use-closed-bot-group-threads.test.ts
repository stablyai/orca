import { describe, expect, it, vi } from 'vitest'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import {
  closedBotGroupThreadsDeviceKey,
  createDefaultClosedBotGroupThreadsBackend,
  type ClosedBotGroupThreadsLegacyStorage,
  type ClosedBotGroupThreadsReadResult
} from './closed-bot-group-threads-backend'
import {
  applyPendingClosedThreadChanges,
  closedBotGroupThreadsScope,
  encodeClosedBotGroupThreadsDeviceValue,
  parseClosedBotGroupThreads,
  parseClosedBotGroupThreadsDeviceValue,
  serializeClosedBotGroupThreads
} from './closed-bot-group-threads-codec'
import {
  CLOSED_BOT_GROUP_THREADS_RETRY_COOLDOWN_MS,
  createClosedBotGroupThreadsStore
} from './closed-bot-group-threads-store'

const keyOf = (g: string) => closedBotGroupThreadsStorageKey('host-1', g)
const decodeRow = (rows: Map<string, string>, key: string) =>
  parseClosedBotGroupThreadsDeviceValue(decodeDeviceStoreValue(rows.get(key)!))

function fakeDeviceStore(initial: Record<string, string> = {}) {
  const rows = new Map(Object.entries(initial))
  const state = { failReads: false, writeCalls: 0 }
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_t, keys) =>
      state.failReads
        ? { status: 'unavailable' }
        : { status: 'ok', values: keys.map((k) => rows.get(k) ?? null) },
    write: async (_t, ops) => {
      state.writeCalls += 1
      ops.forEach(({ key, value }) => (value === null ? rows.delete(key) : rows.set(key, value)))
      return { written: true }
    }
  }
  return { store, rows, state }
}

function fakeLegacy(
  initial: Record<string, string> = {},
  dropWrites = false,
  readError: ((key: string) => Error | null) | null = null
) {
  const [data, state] = [new Map(Object.entries(initial)), { dropWrites, readError }]
  const storage: ClosedBotGroupThreadsLegacyStorage = {
    getItem: (k) => {
      const err = state.readError?.(k)
      return err ? Promise.reject(err) : Promise.resolve(data.get(k) ?? null)
    },
    writeAndReadBack: (k, v) => {
      if (!state.dropWrites) {
        void (v === null ? data.delete(k) : data.set(k, v))
      }
      return Promise.resolve(data.get(k) ?? null)
    }
  }
  return { storage, data, state }
}

const openStore = (
  ds: PageDeviceStore | null,
  legacyStorage: ClosedBotGroupThreadsLegacyStorage,
  now: () => number
) =>
  createClosedBotGroupThreadsStore(
    createDefaultClosedBotGroupThreadsBackend({ getDeviceStore: () => ds, legacyStorage, now }),
    { now }
  )

async function mount(s: ReturnType<typeof openStore>, k: string, run: () => Promise<void> | void) {
  const unsub = s.subscribe(k, () => {})
  await s.whenIdle(k)
  await run()
  await s.whenIdle(k)
  unsub()
}

describe('closed bot group threads codec', () => {
  it('round-trips local and relayed execution-host scopes without colliding', () => {
    const local = closedBotGroupThreadsScope(undefined)
    const remote = closedBotGroupThreadsScope('runtime:studio-mac')
    const encoded = serializeClosedBotGroupThreads(
      { [local]: ['t-1', 't-1', 't-2'], [remote]: ['t-9'] },
      local
    )
    expect(encoded).not.toBeNull()
    expect(parseClosedBotGroupThreads(encoded)).toEqual({
      local: ['t-1', 't-2'],
      'runtime:studio-mac': ['t-9']
    })
  })

  it('recovers from non-object, corrupt, and missing storage payloads', () => {
    expect(parseClosedBotGroupThreads('["t-1", "t-2"]')).toEqual({})
    expect(parseClosedBotGroupThreads('{not-json')).toEqual({})
    expect(parseClosedBotGroupThreads(null)).toEqual({})
    expect(parseClosedBotGroupThreadsDeviceValue(null)).toEqual({ kind: 'corrupt' })
    expect(parseClosedBotGroupThreadsDeviceValue({ v: 2, record: {} })).toEqual({
      kind: 'unsupported-version'
    })
  })

  it('trims other scopes before the active scope so a new closure survives the cap', () => {
    const singleScope = serializeClosedBotGroupThreads(
      { local: ['thread-1', 'thread-2', 'thread-3', 'thread-4'] },
      'local',
      38
    )
    expect(singleScope).not.toBeNull()
    expect(singleScope!.length).toBeLessThanOrEqual(38)
    expect(parseClosedBotGroupThreads(singleScope)).toEqual({ local: ['thread-3', 'thread-4'] })
    expect(serializeClosedBotGroupThreads({ local: [] }, 'local')).toBeNull()

    const crossScope = serializeClosedBotGroupThreads(
      { 'runtime:other': ['old-1', 'old-2', 'old-3'], local: ['newest'] },
      'local',
      50
    )
    expect(crossScope).not.toBeNull()
    expect(crossScope!.length).toBeLessThanOrEqual(50)
    expect(parseClosedBotGroupThreads(crossScope)).toEqual({
      'runtime:other': ['old-3'],
      local: ['newest']
    })

    const dev = encodeClosedBotGroupThreadsDeviceValue(
      { 'runtime:other': ['old-1', 'old-2'], local: ['t-1', 't-2', 't-3'] },
      'local',
      1_000,
      { maxEncodedChars: 58, encode: JSON.stringify }
    )
    expect(parseClosedBotGroupThreadsDeviceValue(JSON.parse(dev!))).toEqual({
      kind: 'ok',
      savedAt: 1_000,
      legacyClearPending: false,
      record: { local: ['t-2', 't-3'] }
    })
  })

  it('reconciles pre-load opens and closes onto the persisted record without clobbering', () => {
    const loaded = { local: ['t-1', 't-2'], 'runtime:studio-mac': ['t-9'] }
    expect(
      applyPendingClosedThreadChanges(loaded, [
        { scope: 'local', id: 't-1', closed: false },
        { scope: 'local', id: 't-3', closed: true }
      ])
    ).toEqual({
      local: ['t-2', 't-3'],
      'runtime:studio-mac': ['t-9']
    })
    expect(
      applyPendingClosedThreadChanges(loaded, [
        { scope: 'local', id: 't-2', closed: true },
        { scope: 'local', id: 't-99', closed: false }
      ])
    ).toBe(loaded)
  })
})

describe('closed bot group threads persistence', () => {
  it('survives cold relaunch via deviceStore when pageStorage rejects/drops writes, refreshes past 7d, and survives 30d TTL via AsyncStorage mirror', async () => {
    const [DAY, t0, k1, k2] = [86_400_000, 1_700_000_000_000, keyOf('g1'), keyOf('g2')]
    const [dev1, dev2] = [closedBotGroupThreadsDeviceKey(k1), closedBotGroupThreadsDeviceKey(k2)]
    const device = fakeDeviceStore()
    const failed = () => Object.assign(new Error('failed'), { code: 'native_verb_failed' })
    const legacy = fakeLegacy({}, true, (k) =>
      k.includes('closedBotGroupThreads:') ? failed() : null
    )
    const ids = Array.from({ length: 59 }, (_, i) => `t-${String(i + 1)}`)
    let clk = t0
    const s1 = openStore(device.store, legacy.storage, () => clk)
    await mount(s1, k1, async () => {
      ids.forEach((id) => s1.setClosed(k1, 'local', id, true))
      await s1.whenIdle(k1)
      clk = t0 + 8 * DAY
      s1.flushUnpersisted()
    })
    const w0 = device.state.writeCalls
    for (const [dt, w, savedAt] of [
      [9 * DAY, w0, t0 + 8 * DAY],
      [16 * DAY, w0 + 1, t0 + 16 * DAY],
      [16 * DAY + 60_000, w0 + 1, t0 + 16 * DAY]
    ] as const) {
      const s = openStore(device.store, legacy.storage, () => t0 + dt)
      await mount(s, k1, () => expect(s.getSnapshot(k1).record).toEqual({ local: ids }))
      expect([device.state.writeCalls, decodeRow(device.rows, dev1)]).toEqual([
        w,
        { kind: 'ok', savedAt, legacyClearPending: false, record: { local: ids } }
      ])
    }

    const leg2 = fakeLegacy({ [k2]: JSON.stringify({ local: ['t-old'] }) }, false, failed)
    const transient = openStore(device.store, leg2.storage, () => t0)
    await mount(transient, k2, () => {
      expect(transient.getSnapshot(k2).memoryOnly).toBe(true)
      transient.setClosed(k2, 'local', 't-new', true)
    })
    expect([device.rows.has(dev2), parseClosedBotGroupThreads(leg2.data.get(k2) ?? null)]).toEqual([
      false,
      { local: ['t-old'] }
    ])

    leg2.state.readError = null
    device.rows.set(dev2, 'corrupt-row')
    const m1 = openStore(device.store, leg2.storage, () => t0)
    await mount(m1, k2, () => m1.setClosed(k2, 'local', 't-2', true))
    expect(parseClosedBotGroupThreads(leg2.data.get(k2) ?? null)).toEqual({
      local: ['t-old', 't-2']
    })
    device.rows.delete(dev2)
    const m2 = openStore(device.store, leg2.storage, () => t0 + 31 * DAY)
    await mount(m2, k2, () => {
      expect(m2.getSnapshot(k2).record).toEqual({ local: ['t-old', 't-2'] })
      expect(device.rows.has(dev2)).toBe(true)
      leg2.state.dropWrites = true
      ;['t-old', 't-2'].forEach((id) => m2.setClosed(k2, 'local', id, false))
    })
    for (const [drop, day] of [
      [true, 32],
      [false, 33]
    ] as const) {
      leg2.state.dropWrites = drop
      const m = openStore(device.store, leg2.storage, () => t0 + day * DAY)
      await mount(m, k2, () => expect(m.getSnapshot(k2).record).toEqual({}))
    }
    expect([leg2.data.has(k2), device.rows.has(dev2)]).toEqual([false, false])
  })

  it('retains unpersisted closes/reopens on write failure, flushes on backgrounding, reconciles after read recovery, and preserves v2 rows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const [legacy, key, kRec, kFut] = [
        fakeLegacy({}, true),
        keyOf('g-drop'),
        keyOf('g-rec'),
        keyOf('g-future')
      ]
      const store = openStore(null, legacy.storage, () => 1_700_000_000_000)
      await mount(store, key, () => store.setClosed(key, 'local', 't-1', true))
      expect(legacy.data.size).toBe(0)
      await mount(store, key, async () => {
        expect(store.getSnapshot(key).record).toEqual({ local: ['t-1'] })
        legacy.state.dropWrites = false
        store.setClosed(key, 'local', 't-2', true)
        await store.whenIdle(key)
        expect(parseClosedBotGroupThreads(legacy.data.get(key) ?? null)).toEqual({
          local: ['t-1', 't-2']
        })
        legacy.state.dropWrites = true
        ;['t-1', 't-2'].forEach((id) => store.setClosed(key, 'local', id, false))
      })
      await mount(store, key, async () => {
        expect(store.getSnapshot(key).record).toEqual({})
        legacy.state.dropWrites = false
        store.flushUnpersisted()
      })
      expect([legacy.data.has(key), store.getSnapshot(key).loaded]).toEqual([false, false])

      const futureRow = encodeDeviceStoreValue({ v: 2, record: { local: ['t-future'] } })
      const rowRec = encodeDeviceStoreValue({
        v: 1,
        savedAt: 1_700_000_000_000,
        record: { local: ['t-existing'] }
      })
      const device = fakeDeviceStore({
        [closedBotGroupThreadsDeviceKey(kRec)]: rowRec,
        [closedBotGroupThreadsDeviceKey(kFut)]: futureRow
      })
      device.state.failReads = true
      let clock = 1_700_000_000_000
      const recStore = openStore(device.store, fakeLegacy().storage, () => clock)
      await mount(recStore, kRec, () => recStore.setClosed(kRec, 'local', 't-new', true))
      expect(device.state.writeCalls).toBe(0)
      device.state.failReads = false
      clock += CLOSED_BOT_GROUP_THREADS_RETRY_COOLDOWN_MS + 1
      const merged = { local: ['t-existing', 't-new'] }
      await mount(recStore, kRec, () =>
        expect([
          recStore.getSnapshot(kRec),
          decodeRow(device.rows, closedBotGroupThreadsDeviceKey(kRec))
        ]).toEqual([
          { loaded: true, memoryOnly: false, record: merged },
          { kind: 'ok', savedAt: clock, legacyClearPending: false, record: merged }
        ])
      )
      await mount(recStore, kFut, () => expect(recStore.getSnapshot(kFut).memoryOnly).toBe(true))
      expect(device.rows.get(closedBotGroupThreadsDeviceKey(kFut))).toBe(futureRow)
    } finally {
      warn.mockRestore()
    }
  })

  it('persists pre-load closes after unmount, preserves a pre-load close after reopen, and coalesces write bursts', async () => {
    const data = new Map<string, Record<string, string[]>>()
    const reads: ((r: ClosedBotGroupThreadsReadResult) => void)[] = []
    const writes: (() => void)[] = []
    let [deferReads, deferWrites, writeCalls, notices] = [true, false, 0, 0]
    const store = createClosedBotGroupThreadsStore({
      read: (k) =>
        deferReads
          ? new Promise((r) => reads.push(r))
          : Promise.resolve({ ok: true, record: data.get(k) ?? {} }),
      write: (k, rec) => {
        writeCalls += 1
        const apply = () => void data.set(k, rec)
        return deferWrites
          ? new Promise((r) => writes.push(() => (apply(), r(true))))
          : (apply(), Promise.resolve(true))
      }
    })
    const [k1, k2, k3] = [keyOf('g1'), keyOf('g2'), keyOf('g3')]
    const u1 = store.subscribe(k1, () => void (notices += 1))
    await Promise.resolve()
    store.setClosed(k1, 'local', 't-1', true)
    u1()
    const before = notices
    reads.shift()!({ ok: true, record: { local: ['t-0'] } })
    await store.whenIdle(k1)
    expect([notices, data.get(k1)]).toEqual([before, { local: ['t-0', 't-1'] }])

    const u2 = store.subscribe(k2, () => {})
    await Promise.resolve()
    ;(
      [
        ['t-1', false],
        ['t-1', true],
        ['t-2', false]
      ] as const
    ).forEach(([id, c]) => store.setClosed(k2, 'local', id, c))
    reads.shift()!({ ok: true, record: { local: ['t-1', 't-2'] } })
    await store.whenIdle(k2)
    expect(store.getSnapshot(k2).record).toEqual({ local: ['t-1'] })
    u2()

    ;[deferReads, writeCalls] = [false, 0]
    await mount(store, k3, async () => {
      deferWrites = true
      Array.from({ length: 20 }, (_, i) => store.setClosed(k3, 'local', `t-${String(i + 1)}`, true))
      await Promise.resolve()
      while (writes.length > 0) {
        writes.shift()!()
        await Promise.resolve()
        await Promise.resolve()
      }
    })
    expect([writeCalls <= 2, data.get(k3)?.local.length]).toEqual([true, 20])
  })
})
