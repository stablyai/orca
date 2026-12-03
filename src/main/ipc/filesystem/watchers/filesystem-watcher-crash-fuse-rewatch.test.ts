import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handleMock, subscribeMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  subscribeMock: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: { handle: handleMock },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('fs/promises', () => ({ stat: vi.fn(async () => ({ isDirectory: () => true })) }))
vi.mock('../watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: subscribeMock,
  disposeWatcherProcess: vi.fn(),
  setSharedWatcherDeliveryStallListener: vi.fn()
}))

import { closeAllWatchers } from './filesystem-watcher-shutdown'
import { registerFilesystemWatcherHandlers } from './filesystem-watcher-handlers'
import { WatcherProcessFailure } from '../watcher-process/parcel-watcher-process-failure'

type WatchCallback = (err: Error | null, events: unknown[]) => void

function createWatcherSender(id: number) {
  return { id, isDestroyed: () => false, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}
type WatchHandler = (event: unknown, args: unknown) => Promise<void>

const repo = process.platform === 'win32' ? 'C:\\repo' : '/repo'

describe('local watcher after the crash fuse opens', () => {
  let watchWorktree: WatchHandler
  let unwatchWorktree: WatchHandler

  beforeEach(async () => {
    vi.useRealTimers()
    handleMock.mockReset()
    subscribeMock.mockReset()
    handleMock.mockImplementation((channel: string, handler: WatchHandler) => {
      if (channel === 'fs:watchWorktree') {
        watchWorktree = handler
      } else if (channel === 'fs:unwatchWorktree') {
        unwatchWorktree = handler
      }
    })
    registerFilesystemWatcherHandlers()
    await closeAllWatchers()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await closeAllWatchers()
  })

  const overflow = { worktreePath: repo, events: [{ kind: 'overflow', absolutePath: repo }] }
  const catchUp = { ...overflow, resync: true, watchStillDown: true }
  const fsChangedCalls = (sender: ReturnType<typeof createWatcherSender>) =>
    sender.send.mock.calls.filter(([channel]) => channel === 'fs:changed')

  async function watchThenTripFuse() {
    const callbacks: WatchCallback[] = []
    subscribeMock.mockImplementation(async (_dir: string, callback: WatchCallback) => {
      callbacks.push(callback)
      return { unsubscribe: vi.fn().mockResolvedValue(undefined) }
    })
    const sender = createWatcherSender(1)
    await watchWorktree({ sender }, { worktreePath: repo })
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    callbacks[0](
      new WatcherProcessFailure('crashed repeatedly', 'supervisor', 'supervisor_crash_fuse'),
      []
    )
    sender.send.mockClear()
    return sender
  }

  it('resyncs during the cooldown, then rewatches and stops resyncing', async () => {
    vi.useFakeTimers()
    const sender = await watchThenTripFuse()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(fsChangedCalls(sender)).toEqual([['fs:changed', catchUp]])
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 10_001)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    expect(fsChangedCalls(sender)).toHaveLength(29)

    await vi.advanceTimersByTimeAsync(1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(sender.send).toHaveBeenCalledWith('fs:changed', { ...overflow, resync: true })
    sender.send.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fsChangedCalls(sender)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops resyncing when the last listener unwatches during the cooldown', async () => {
    vi.useFakeTimers()
    const sender = await watchThenTripFuse()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fsChangedCalls(sender)).toHaveLength(1)

    await unwatchWorktree({ sender }, { worktreePath: repo })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fsChangedCalls(sender)).toHaveLength(1)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
  })

  it('arms no timer while every root is watched', async () => {
    vi.useFakeTimers()
    subscribeMock.mockResolvedValue({ unsubscribe: vi.fn().mockResolvedValue(undefined) })
    await watchWorktree({ sender: createWatcherSender(1) }, { worktreePath: repo })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps waiting while the fuse stays open and resyncs once it closes', async () => {
    vi.useFakeTimers()
    const fuseOpen = new WatcherProcessFailure(
      'watcher unavailable',
      'supervisor',
      'process_unavailable'
    )
    subscribeMock
      .mockRejectedValueOnce(fuseOpen)
      .mockRejectedValueOnce(fuseOpen)
      .mockResolvedValue({ unsubscribe: vi.fn().mockResolvedValue(undefined) })
    const sender = createWatcherSender(1)
    await watchWorktree({ sender }, { worktreePath: repo })
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(sender.send).not.toHaveBeenCalledWith('fs:changed', { ...overflow, resync: true })
    expect(sender.send).toHaveBeenCalledWith('fs:changed', catchUp)

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(subscribeMock).toHaveBeenCalledTimes(3)
    expect(sender.send).toHaveBeenCalledWith('fs:changed', {
      worktreePath: repo,
      events: [{ kind: 'overflow', absolutePath: repo }],
      resync: true
    })
  })
})
