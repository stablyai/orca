import { describe, expect, it, vi } from 'vitest'
import {
  readMirroredKeyOrStore,
  retainMirroredStorage,
  writeMirroredStorage
} from '../storage/mirrored-storage-keys'
import {
  applyPendingClosedThreadChanges,
  closedBotGroupThreadsScope,
  parseClosedBotGroupThreads,
  serializeClosedBotGroupThreads
} from './closed-bot-group-threads-codec'
import {
  createClosedBotGroupThreadsStore,
  defaultClosedBotGroupThreadsStore,
  type ClosedBotGroupThreadsStorage
} from './closed-bot-group-threads-store'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: memoryStorage().storage
}))

function memoryStorage(initial: Record<string, string> = {}, deferReads = false) {
  const data = new Map(Object.entries(initial))
  const reads: {
    resolve: (v: string | null) => void
    reject: (e: Error) => void
  }[] = []
  let writes = 0
  const storage: ClosedBotGroupThreadsStorage = {
    getItem: (key) =>
      deferReads
        ? new Promise((resolve, reject) => {
            reads.push({ resolve, reject })
          })
        : Promise.resolve(data.get(key) ?? null),
    setItem: (key, value) => {
      writes += 1
      data.set(key, value)
      return Promise.resolve()
    },
    removeItem: (key) => {
      writes += 1
      data.delete(key)
      return Promise.resolve()
    }
  }
  return { storage, data, reads, writeCount: () => writes }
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
  it('keeps a reopen newer than the page snapshot when the original read finishes', async () => {
    const key = 'orca:closedBotGroupThreads:host-1:group-4'
    const backing = memoryStorage({}, true)
    const store = createClosedBotGroupThreadsStore(backing.storage)
    const unsubscribe = store.subscribe(key, () => {})
    await Promise.resolve()

    store.setClosed(key, 'local', 'reopened', true)
    store.setClosed(key, 'local', 'still-closed', true)
    store.receiveStorage(key, JSON.stringify({ local: ['reopened', 'closed-on-page'] }))
    store.setClosed(key, 'local', 'reopened', false)
    backing.reads.shift()!.resolve(null)
    await store.whenIdle(key)

    const expected = { local: ['closed-on-page', 'still-closed'] }
    expect(store.getSnapshot(key).record).toEqual(expected)
    expect(parseClosedBotGroupThreads(backing.data.get(key) ?? null)).toEqual(expected)
    unsubscribe()
  })

  it('reloads a native close and reopen while the page still retains the storage key', async () => {
    const key = 'orca:closedBotGroupThreads:host-1:retained'
    const release = retainMirroredStorage([key])
    const store = defaultClosedBotGroupThreadsStore
    try {
      writeMirroredStorage(key, null)
      store.setClosed(key, 'local', 'thread', true)
      await store.whenIdle(key)
      expect(parseClosedBotGroupThreads(await readMirroredKeyOrStore(key))).toEqual({
        local: ['thread']
      })

      store.setClosed(key, 'local', 'thread', false)
      await store.whenIdle(key)
      expect(await readMirroredKeyOrStore(key)).toBeNull()
    } finally {
      release()
    }
  })

  it('persists pre-load closes after unmount on a successful read and skips writes on rejected reads', async () => {
    const key = 'orca:closedBotGroupThreads:host-1:group-1'
    const backing = memoryStorage({ [key]: JSON.stringify({ local: ['t-0'] }) }, true)
    const store = createClosedBotGroupThreadsStore(backing.storage)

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

    const failingKey = 'orca:closedBotGroupThreads:host-1:group-2'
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
    const key = 'orca:closedBotGroupThreads:host-1:group-3'
    const backing = memoryStorage({ [key]: JSON.stringify({ local: ['t-1', 't-2'] }) }, true)
    const store = createClosedBotGroupThreadsStore(backing.storage)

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
    const key = 'orca:closedBotGroupThreads:host-1:group-1'
    const backing = memoryStorage()
    const store = createClosedBotGroupThreadsStore(backing.storage)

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
