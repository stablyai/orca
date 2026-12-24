import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hydrateBotSidebarPinnedKeys,
  writeBotSidebarPinnedKeys
} from './bot-sidebar-pinned-keys-write'

type Deferred<T = void> = {
  resolve: (value: T) => void
  reject: (error: Error) => void
  promise: Promise<T>
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { resolve, reject, promise }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('bot-sidebar-pinned-keys-write', () => {
  it('keeps local pins while sequential writes are in flight, then resumes authoritative hydration', async () => {
    const first = deferred()
    const second = deferred()
    const pending = [first, second]
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => pending.shift()!.promise
        }
      }
    })

    // Unpin A ([B]), then immediately unpin B ([]) before the first echo settles.
    writeBotSidebarPinnedKeys(['local/b'])
    writeBotSidebarPinnedKeys([])

    const local: readonly string[] = []
    // Earlier echo carrying [B] must not restore B while the second write is still in flight.
    expect(hydrateBotSidebarPinnedKeys(['local/b'], local)).toBe(local)

    first.resolve()
    await flushMicrotasks()
    expect(hydrateBotSidebarPinnedKeys(['local/b'], local)).toBe(local)

    second.resolve()
    await flushMicrotasks()
    // Once all writes settle, hydration adopts persisted state again.
    expect(hydrateBotSidebarPinnedKeys(['local/c'], local)).toEqual(['local/c'])
  })

  it('releases the hold when a write throws synchronously or rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => {
            throw new Error('bridge offline')
          }
        }
      }
    })

    writeBotSidebarPinnedKeys(['local/a'])
    await flushMicrotasks()

    expect(hydrateBotSidebarPinnedKeys(['local/persisted'], ['local/a'])).toEqual([
      'local/persisted'
    ])
  })

  it('reconciles persisted pins when the final write fails after an earlier write broadcast', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = deferred()
    const second = deferred()
    const pending = [first, second]
    let local: readonly string[] = []
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => pending.shift()!.promise
        }
      }
    })

    // With A/B pinned, unpin A ([B]) and then unpin B ([]).
    writeBotSidebarPinnedKeys(['local/b'], (persisted) => {
      local = persisted
    })
    writeBotSidebarPinnedKeys([], (persisted) => {
      local = persisted
    })

    // First write persists [B] and broadcasts while second write is still pending; no flash yet.
    expect(hydrateBotSidebarPinnedKeys(['local/b'], local)).toBe(local)
    first.resolve()
    await flushMicrotasks()
    expect(local).toEqual([])

    // Second write rejects; settlement must reconcile local pins back to persisted [B].
    second.reject(new Error('disk full'))
    await flushMicrotasks()
    expect(local).toEqual(['local/b'])
  })

  it('fetches authoritative persisted pins via ui.get when a write fails without a broadcast, unless superseded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = deferred()
    const readPersisted = deferred<{ botSidebarPinnedKeys: string[] }>()
    let local: readonly string[] = []
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => failing.promise,
          get: () => readPersisted.promise
        }
      }
    })

    writeBotSidebarPinnedKeys([], (persisted) => {
      local = persisted
    })
    failing.reject(new Error('ipc failed'))
    await flushMicrotasks()
    expect(local).toEqual([])

    readPersisted.resolve({ botSidebarPinnedKeys: ['local/a', 'local/b'] })
    await flushMicrotasks()
    expect(local).toEqual(['local/a', 'local/b'])

    // A stale ui.get response must not clobber a newer user write started before ui.get resolves.
    const secondFail = deferred()
    const staleRead = deferred<{ botSidebarPinnedKeys: string[] }>()
    const thirdWrite = deferred()
    const writes = [secondFail, thirdWrite]
    local = ['local/b']
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => writes.shift()!.promise,
          get: () => staleRead.promise
        }
      }
    })

    writeBotSidebarPinnedKeys(['local/b'], (persisted) => {
      local = persisted
    })
    secondFail.reject(new Error('transient'))
    await flushMicrotasks()

    local = ['local/c']
    writeBotSidebarPinnedKeys(['local/c'], (persisted) => {
      local = persisted
    })
    staleRead.resolve({ botSidebarPinnedKeys: ['local/a'] })
    await flushMicrotasks()
    expect(local).toEqual(['local/c'])

    thirdWrite.resolve()
    await flushMicrotasks()
    expect(local).toEqual(['local/c'])
  })
})
