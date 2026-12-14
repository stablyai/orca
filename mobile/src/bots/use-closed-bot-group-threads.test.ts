import { describe, expect, it } from 'vitest'
import {
  applyPendingClosedThreadChanges,
  closedBotGroupThreadsScope,
  parseClosedBotGroupThreads,
  serializeClosedBotGroupThreads
} from './closed-bot-group-threads-codec'
import { createClosedBotGroupThreadsStore } from './closed-bot-group-threads-store'
import type {
  ClosedBotGroupThreadsBackend,
  ClosedBotGroupThreadsReadResult
} from './closed-bot-group-threads-backend'

function memoryStorage(initial: Record<string, string> = {}, deferReads = false) {
  const data = new Map(Object.entries(initial))
  const reads: {
    resolve: (v: string | null) => void
    reject: (e: Error) => void
  }[] = []
  let writes = 0
  const toResult = (raw: string | null): ClosedBotGroupThreadsReadResult => ({
    ok: true,
    record: parseClosedBotGroupThreads(raw),
    hasStoredRow: raw !== null
  })
  const backend: ClosedBotGroupThreadsBackend = {
    read: (key) =>
      deferReads
        ? new Promise((resolve, reject) => {
            reads.push({ resolve: (v) => resolve(toResult(v)), reject })
          })
        : Promise.resolve(toResult(data.get(key) ?? null)),
    write: (key, record, activeScope) => {
      writes += 1
      const serialized = serializeClosedBotGroupThreads(record, activeScope)
      if (serialized === null) {
        data.delete(key)
      } else {
        data.set(key, serialized)
      }
      return Promise.resolve(true)
    }
  }
  return { backend, data, reads, writeCount: () => writes }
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

describe('closed bot group threads shared store', () => {
  it('persists pre-load closes after unmount on a successful read and skips writes on rejected reads', async () => {
    const key = 'topo:closedBotGroupThreads:host-1:group-1'
    const backing = memoryStorage({ [key]: JSON.stringify({ local: ['t-0'] }) }, true)
    const store = createClosedBotGroupThreadsStore(backing.backend)

    let notifications = 0
    const unsubscribe = store.subscribe(key, () => {
      notifications += 1
    })
    await Promise.resolve()
    store.setClosed(key, 'local', 't-1', true)
    unsubscribe()
    const notificationsBeforeResolve = notifications

    backing.reads.shift()!.resolve(backing.data.get(key) ?? null)
    await store.whenIdle(key)
    expect(notifications).toBe(notificationsBeforeResolve)
    expect(parseClosedBotGroupThreads(backing.data.get(key) ?? null)).toEqual({
      local: ['t-0', 't-1']
    })

    const failingKey = 'topo:closedBotGroupThreads:host-1:group-2'
    const writesBeforeReject = backing.writeCount()
    const unsubFailing = store.subscribe(failingKey, () => {})
    await Promise.resolve()
    store.setClosed(failingKey, 'local', 't-2', true)
    unsubFailing()
    backing.reads.shift()!.reject(new Error('storage unavailable'))
    await store.whenIdle(failingKey)
    expect(backing.writeCount()).toBe(writesBeforeReject)
    const unsubReopened = store.subscribe(failingKey, () => {})
    expect(store.getSnapshot(failingKey).record).toEqual({ local: ['t-2'] })
    store.setClosed(failingKey, 'local', 't-3', true)
    await store.whenIdle(failingKey)
    expect(backing.writeCount()).toBe(writesBeforeReject)
    unsubReopened()
  })

  it('preserves a pre-load close that follows an initial-route open and reopens otherwise', async () => {
    const key = 'topo:closedBotGroupThreads:host-1:group-3'
    const backing = memoryStorage({ [key]: JSON.stringify({ local: ['t-1', 't-2'] }) }, true)
    const store = createClosedBotGroupThreadsStore(backing.backend)

    const unsub = store.subscribe(key, () => {})
    await Promise.resolve()
    store.setClosed(key, 'local', 't-1', false)
    store.setClosed(key, 'local', 't-1', true)
    store.setClosed(key, 'local', 't-2', false)
    backing.reads.shift()!.resolve(backing.data.get(key) ?? null)
    await store.whenIdle(key)

    expect(store.getSnapshot(key).record).toEqual({ local: ['t-1'] })
    expect(parseClosedBotGroupThreads(backing.data.get(key) ?? null)).toEqual({ local: ['t-1'] })
    unsub()
  })

  it('shares state and serializes writes across mounted subscribers without losing closes', async () => {
    const key = 'topo:closedBotGroupThreads:host-1:group-1'
    const backing = memoryStorage()
    const store = createClosedBotGroupThreadsStore(backing.backend)

    const unsubFirst = store.subscribe(key, () => {})
    const unsubSecond = store.subscribe(key, () => {})
    await store.whenIdle(key)

    store.setClosed(key, 'local', 't-b', true)
    store.setClosed(key, 'local', 't-a', true)
    await store.whenIdle(key)

    expect(store.getSnapshot(key).record).toEqual({ local: ['t-b', 't-a'] })
    expect(parseClosedBotGroupThreads(backing.data.get(key) ?? null)).toEqual({
      local: ['t-b', 't-a']
    })

    unsubFirst()
    unsubSecond()
  })
})
