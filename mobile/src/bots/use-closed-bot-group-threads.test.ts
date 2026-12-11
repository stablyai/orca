import { describe, expect, it, vi } from 'vitest'
import { encodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import {
  CLOSED_BOT_GROUP_THREADS_REFRESH_MS,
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

function fakeDeviceStore(initial: Record<string, string> = {}) {
  const rows = new Map(Object.entries(initial))
  const state = { failReads: false, writeCalls: 0 }
  const store: PageDeviceStore = {
    available: () => true,
    read: async (t, keys) =>
      state.failReads || t !== 'draft'
        ? { status: 'unavailable' }
        : { status: 'ok', values: keys.map((k) => rows.get(k) ?? null) },
    write: async (t, ops) => {
      state.writeCalls += 1
      if (t !== 'draft') {
        return { written: false, refusal: 'unavailable' }
      }
      ops.forEach(({ key, value }) => (value === null ? rows.delete(key) : rows.set(key, value)))
      return { written: true }
    }
  }
  return { store, rows, state }
}

function fakeLegacy(initial: Record<string, string> = {}, dropWrites = false, rejectReads = false) {
  const data = new Map(Object.entries(initial))
  const state = { dropWrites, rejectReads }
  const storage: ClosedBotGroupThreadsLegacyStorage = {
    getItem: (k) =>
      state.rejectReads
        ? Promise.reject(new Error('denied'))
        : Promise.resolve(data.get(k) ?? null),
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

async function mount(
  s: ReturnType<typeof createClosedBotGroupThreadsStore>,
  k: string,
  run: () => Promise<void> | void
) {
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
    const t0 = 1_700_000_000_000
    const [k1, k2] = [keyOf('g1'), keyOf('g2')]
    const device = fakeDeviceStore()
    const legacy = fakeLegacy({}, true, true)
    const ids = Array.from({ length: 59 }, (_, i) => `t-${String(i + 1)}`)
    const s1 = openStore(device.store, legacy.storage, () => t0)
    await mount(s1, k1, () => ids.forEach((id) => s1.setClosed(k1, 'local', id, true)))
    const w0 = device.state.writeCalls
    for (const [dt, exp] of [
      [86_400_000, w0],
      [CLOSED_BOT_GROUP_THREADS_REFRESH_MS + 1_000, w0 + 1],
      [CLOSED_BOT_GROUP_THREADS_REFRESH_MS + 61_000, w0 + 1]
    ] as const) {
      const s = openStore(device.store, legacy.storage, () => t0 + dt)
      await mount(s, k1, () => expect(s.getSnapshot(k1).record).toEqual({ local: ids }))
      expect(device.state.writeCalls).toBe(exp)
    }

    const devKey = closedBotGroupThreadsDeviceKey(k2)
    const leg2 = fakeLegacy({ [k2]: JSON.stringify({ local: ['t-old'] }) })
    const m1 = openStore(device.store, leg2.storage, () => t0)
    await mount(m1, k2, () => m1.setClosed(k2, 'local', 't-2', true))
    expect(parseClosedBotGroupThreads(leg2.data.get(k2) ?? null)).toEqual({
      local: ['t-old', 't-2']
    })
    device.rows.delete(devKey)
    const m2 = openStore(device.store, leg2.storage, () => t0 + 31 * 86_400_000)
    await mount(m2, k2, () =>
      expect(m2.getSnapshot(k2).record).toEqual({ local: ['t-old', 't-2'] })
    )
    expect(device.rows.has(devKey)).toBe(true)
    leg2.state.dropWrites = true
    await mount(m2, k2, () => {
      m2.setClosed(k2, 'local', 't-old', false)
      m2.setClosed(k2, 'local', 't-2', false)
    })
    for (const [drop, day] of [
      [true, 32],
      [false, 33]
    ] as const) {
      leg2.state.dropWrites = drop
      const m = openStore(device.store, leg2.storage, () => t0 + day * 86_400_000)
      await mount(m, k2, () => expect(m.getSnapshot(k2).record).toEqual({}))
    }
    expect(leg2.data.has(k2)).toBe(false)
    expect(device.rows.has(devKey)).toBe(false)
  })

  it('retains unpersisted closes/reopens on write failure, flushes on backgrounding, reconciles after read recovery, and preserves v2 rows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const legacy = fakeLegacy({}, true)
      const [key, kRec, kFut] = [keyOf('g-drop'), keyOf('g-rec'), keyOf('g-future')]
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
        store.setClosed(key, 'local', 't-1', false)
        store.setClosed(key, 'local', 't-2', false)
      })
      await mount(store, key, async () => {
        expect(store.getSnapshot(key).record).toEqual({})
        legacy.state.dropWrites = false
        store.flushUnpersisted()
        await store.whenIdle(key)
        expect(legacy.data.has(key)).toBe(false)
      })
      expect(store.getSnapshot(key).loaded).toBe(false)

      const futureRow = encodeDeviceStoreValue({ v: 2, record: { local: ['t-future'] } })
      const device = fakeDeviceStore({
        [closedBotGroupThreadsDeviceKey(kRec)]: encodeDeviceStoreValue({
          v: 1,
          savedAt: 1_700_000_000_000,
          record: { local: ['t-existing'] }
        }),
        [closedBotGroupThreadsDeviceKey(kFut)]: futureRow
      })
      device.state.failReads = true
      let clock = 1_700_000_000_000
      const recStore = openStore(device.store, fakeLegacy().storage, () => clock)
      await mount(recStore, kRec, () => recStore.setClosed(kRec, 'local', 't-new', true))
      expect(device.state.writeCalls).toBe(0)
      device.state.failReads = false
      clock += CLOSED_BOT_GROUP_THREADS_RETRY_COOLDOWN_MS + 1
      await mount(recStore, kRec, () =>
        expect(recStore.getSnapshot(kRec)).toEqual({
          loaded: true,
          memoryOnly: false,
          record: { local: ['t-existing', 't-new'] }
        })
      )
      expect(device.state.writeCalls).toBe(1)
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
    let deferReads = true
    let deferWrites = false
    let writeCalls = 0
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
    let notices = 0
    const u1 = store.subscribe(k1, () => void (notices += 1))
    await Promise.resolve()
    store.setClosed(k1, 'local', 't-1', true)
    u1()
    const before = notices
    reads.shift()!({ ok: true, record: { local: ['t-0'] } })
    await store.whenIdle(k1)
    expect(notices).toBe(before)
    expect(data.get(k1)).toEqual({ local: ['t-0', 't-1'] })

    const u2 = store.subscribe(k2, () => {})
    await Promise.resolve()
    store.setClosed(k2, 'local', 't-1', false)
    store.setClosed(k2, 'local', 't-1', true)
    store.setClosed(k2, 'local', 't-2', false)
    reads.shift()!({ ok: true, record: { local: ['t-1', 't-2'] } })
    await store.whenIdle(k2)
    expect(store.getSnapshot(k2).record).toEqual({ local: ['t-1'] })
    u2()

    deferReads = false
    writeCalls = 0
    await mount(store, k3, async () => {
      deferWrites = true
      for (let i = 1; i <= 20; i += 1) {
        store.setClosed(k3, 'local', `t-${String(i)}`, true)
      }
      await Promise.resolve()
      while (writes.length > 0) {
        writes.shift()!()
        await Promise.resolve()
        await Promise.resolve()
      }
    })
    expect(writeCalls).toBeLessThanOrEqual(2)
    expect(data.get(k3)?.local).toHaveLength(20)
  })
})
