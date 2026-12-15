import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { WatcherProcessSubscribeOptions } from '../ipc/filesystem/watcher-process/parcel-watcher-process-protocol'
import type {
  WatcherProcessCallback,
  WatcherProcessSubscription
} from '../ipc/filesystem/watcher-process/parcel-watcher-process-subscription'
import { watchDirectoryEntries } from './directory-entry-watch'

function fakeSubscribe() {
  let settle!: { resolve: (s: WatcherProcessSubscription) => void; reject: (e: Error) => void }
  let callback!: WatcherProcessCallback
  const unsubscribe = vi.fn(async () => {})
  const subscribe = vi.fn(
    (_dir: string, cb: WatcherProcessCallback, _opts: WatcherProcessSubscribeOptions) =>
      new Promise<WatcherProcessSubscription>((resolve, reject) => {
        callback = cb
        settle = { resolve, reject }
      })
  )
  return {
    subscribe,
    unsubscribe,
    resolve: () => settle.resolve({ unsubscribe }),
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
  watch.close()
  watch.close()
  closedFirst.resolve()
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

it('settles ready when the child stalls, re-reads once the watch lands, and fails a watch never acked', async () => {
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

    const neverAcked = fakeSubscribe()
    const onError = vi.fn()
    watchDirectoryEntries('/root', ['a'], vi.fn(), onError, neverAcked.subscribe)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onError).toHaveBeenCalledTimes(1)
    neverAcked.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(neverAcked.unsubscribe).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
