import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FsChangeEvent } from '../../../../shared/file-watch/filesystem-change-event'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks
} from '../../../ipc/filesystem/watcher-process/parcel-watcher-process-subscription'

const { subscribeMock } = vi.hoisted(() => ({ subscribeMock: vi.fn() }))
vi.mock('../../../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaRuntimeWatcherProcess: subscribeMock,
  forgetRuntimeWatcherProcessRoot: vi.fn()
}))

import { WatcherProcessFailure } from '../../../ipc/filesystem/watcher-process/parcel-watcher-process-failure'
import {
  closeFileExplorerWatcherInWatcherProcess,
  watchFileExplorerInWatcherProcess
} from './file-watcher-host'

const MINUTE = 60_000
const watchLimit = new WatcherProcessFailure(
  "inotify_add_watch on '/repo/src' failed: No space left on device",
  'subscription',
  'subscribe_failed'
)
const crawlTimeout = new WatcherProcessFailure(
  'file watcher subscribe timed out',
  'subscription',
  'subscribe_timeout'
)
const overflow: FsChangeEvent[] = [{ kind: 'overflow', absolutePath: '/repo' }]

describe('runtime file watch on a host that hits the inotify watch limit', () => {
  const installed: { emit: WatcherProcessCallback; hooks: WatcherProcessHooks }[] = []
  const unsubscribe = vi.fn(async () => undefined)
  const batches: FsChangeEvent[][] = []
  const onTerminalError = vi.fn()
  const watch = () =>
    watchFileExplorerInWatcherProcess('/repo', (events) => batches.push(events), onTerminalError)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    installed.length = 0
    batches.length = 0
    onTerminalError.mockReset()
    unsubscribe.mockClear()
    subscribeMock.mockReset()
    subscribeMock.mockImplementation(
      async (
        _dir: string,
        emit: WatcherProcessCallback,
        _opts: unknown,
        hooks: WatcherProcessHooks
      ) => {
        installed.push({ emit, hooks })
        return { unsubscribe }
      }
    )
  })

  afterEach(async () => {
    await closeFileExplorerWatcherInWatcherProcess('/repo')
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps the first watch open, backs off, then delivers one overflow and live events', async () => {
    subscribeMock.mockRejectedValueOnce(watchLimit).mockRejectedValueOnce(watchLimit)
    const close = await watch()

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(batches).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(batches).toEqual([overflow])

    installed[0].emit(null, [{ type: 'update', path: '/repo/a.ts' }])
    expect(batches.at(-1)).toEqual([{ kind: 'update', absolutePath: '/repo/a.ts' }])
    expect(onTerminalError).not.toHaveBeenCalled()
    await close()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('rewatches after an installed watch dies and its recovery hits the limit', async () => {
    const close = await watch()
    subscribeMock.mockRejectedValueOnce(watchLimit)
    installed[0].hooks.onTerminalError?.(watchLimit)
    await vi.advanceTimersByTimeAsync(0)
    expect(batches).toEqual([overflow])

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(subscribeMock).toHaveBeenCalledTimes(3)
    expect(batches).toEqual([overflow, overflow])
    installed[1].emit(null, [{ type: 'update', path: '/repo/a.ts' }])
    expect(batches).toHaveLength(3)
    expect(onTerminalError).not.toHaveBeenCalled()
    await close()
  })

  it('retries at once when a second client joins during the wait, without resetting the backoff', async () => {
    subscribeMock.mockRejectedValueOnce(watchLimit).mockRejectedValueOnce(watchLimit)
    const closeFirst = await watch()
    const closeSecond = await watch()
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(batches).toEqual([])

    const joined: FsChangeEvent[][] = []
    const join = () =>
      watchFileExplorerInWatcherProcess('/repo', (events) => joined.push(events), onTerminalError)
    const [closeThird, closeFourth] = await Promise.all([join(), join()])
    expect(subscribeMock).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    expect(batches).toEqual([overflow, overflow])

    batches.length = 0
    joined.length = 0
    installed[0].emit(null, [{ type: 'update', path: '/repo/a.ts' }])
    const update = [{ kind: 'update', absolutePath: '/repo/a.ts' }]
    expect(batches).toEqual([update, update])
    expect(joined).toEqual([update, update])
    expect(onTerminalError).not.toHaveBeenCalled()
    await Promise.all([closeFirst(), closeSecond(), closeThird(), closeFourth()])
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it.each(['timer', 'join'])(
    'tries the rewatch again when its first crawl times out (%s)',
    async (trigger) => {
      subscribeMock.mockRejectedValueOnce(watchLimit).mockRejectedValueOnce(crawlTimeout)
      const closers = [await watch()]
      if (trigger === 'timer') {
        await vi.advanceTimersByTimeAsync(5 * MINUTE)
      } else {
        closers.push(await watch())
      }

      expect(subscribeMock).toHaveBeenCalledTimes(3)
      expect(batches).toEqual(closers.map(() => overflow))
      expect(onTerminalError).not.toHaveBeenCalled()
      await Promise.all(closers.map((close) => close()))
    }
  )

  it.each([
    ['the last subscriber leaves', async (close: () => Promise<void>) => close()],
    ['the workspace is removed', async () => closeFileExplorerWatcherInWatcherProcess('/repo')]
  ])('stops retrying and frees the root when %s during the wait', async (_, stop) => {
    subscribeMock.mockRejectedValueOnce(watchLimit)
    await stop(await watch())
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    await watch()
    expect(subscribeMock).toHaveBeenCalledTimes(2)
  })
})
