import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { WatcherProcessSubscribeOptions } from '../ipc/filesystem/watcher-process/parcel-watcher-process-protocol'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks,
  WatcherProcessSubscription
} from '../ipc/filesystem/watcher-process/parcel-watcher-process-subscription'
import { watchDirectoryEntries } from './directory-entry-watch'

// Models the supervisor: a record lives from subscribe until unsubscribe, or until an abort that lands before the ack.
function fakeSubscribe() {
  const records = new Set<number>()
  let settle!: { resolve: () => void; reject: (e: Error) => void }
  let callback!: WatcherProcessCallback
  const unsubscribe = vi.fn(async () => {})
  const subscribe = vi.fn(
    (
      _dir: string,
      cb: WatcherProcessCallback,
      _opts: WatcherProcessSubscribeOptions,
      hooks: WatcherProcessHooks = {}
    ) =>
      new Promise<WatcherProcessSubscription>((resolve, reject) => {
        const id = records.size
        records.add(id)
        callback = cb
        const onAbort = (): void => {
          records.delete(id)
          reject(new Error('aborted'))
        }
        hooks.signal?.addEventListener('abort', onAbort, { once: true })
        settle = {
          resolve: () => {
            hooks.signal?.removeEventListener('abort', onAbort)
            resolve({ unsubscribe: async () => (records.delete(id), unsubscribe()) })
          },
          reject
        }
      })
  )
  return {
    subscribe,
    unsubscribe,
    records,
    resolve: () => settle.resolve(),
    reject: () => settle.reject(new Error('subscribe failed')),
    emit: (error: Error | null, names: string[]) =>
      callback(
        error,
        names.map((name) => ({ type: 'update' as const, path: join('/root', name) }))
      )
  }
}

it('names changed entries and fails once, releasing the child subscription', async () => {
  const fake = fakeSubscribe()
  const onChange = vi.fn()
  const onError = vi.fn()
  const watch = watchDirectoryEntries('/root', ['a', 'b'], onChange, onError, fake.subscribe)
  expect(fake.subscribe.mock.calls[0]?.[2]).toEqual({ mode: 'shallow', include: ['a', 'b'] })
  fake.resolve()
  await watch.ready
  fake.emit(null, ['a', 'b'])
  fake.emit(new Error('root deleted'), [])
  fake.emit(new Error('again'), [])
  fake.emit(null, ['a'])
  expect(onChange.mock.calls).toEqual([['a'], ['b']])
  expect(onError).toHaveBeenCalledTimes(1)
  expect(fake.unsubscribe).toHaveBeenCalledTimes(1)
})

it('releases a subscription that settles after close, without reporting it', async () => {
  const closedFirst = fakeSubscribe()
  const onError = vi.fn()
  const watch = watchDirectoryEntries('/root', ['a'], vi.fn(), onError, closedFirst.subscribe)
  // The child acked before close, but the caller has not seen the ack yet.
  closedFirst.resolve()
  watch.close()
  watch.close()
  await Promise.resolve()
  expect(closedFirst.unsubscribe).toHaveBeenCalledTimes(1)

  const failedAfterClose = fakeSubscribe()
  const failed = watchDirectoryEntries('/root', ['a'], vi.fn(), onError, failedAfterClose.subscribe)
  failed.close()
  failedAfterClose.reject()
  // A failed watch still settles `ready`, so callers waiting on it go on to read.
  await failed.ready
  expect(onError).not.toHaveBeenCalled()
})

it('settles ready when the child stalls and re-reads once the watch lands', async () => {
  vi.useFakeTimers()
  try {
    const stalled = fakeSubscribe()
    const onChange = vi.fn()
    const watch = watchDirectoryEntries('/root', ['a'], onChange, vi.fn(), stalled.subscribe)
    await vi.advanceTimersByTimeAsync(2_000)
    await watch.ready
    stalled.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange.mock.calls).toEqual([[null]])
  } finally {
    vi.useRealTimers()
  }
})

it('drops a registration the child never acked on close and on the stall failure', async () => {
  vi.useFakeTimers()
  try {
    const closed = fakeSubscribe()
    const onError = vi.fn()
    watchDirectoryEntries('/root', ['a'], vi.fn(), onError, closed.subscribe).close()
    await vi.advanceTimersByTimeAsync(0)
    expect(closed.records.size).toBe(0)

    const stalled = fakeSubscribe()
    watchDirectoryEntries('/root', ['a'], vi.fn(), onError, stalled.subscribe)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(stalled.records.size).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
