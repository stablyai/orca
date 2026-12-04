import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { readCodexHistoryForNotice, releaseCodexHistoryNoticeReading } from './codex-history-size'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('../worker-threads/worker-thread-spawn', () => ({ spawnWorkerThread: spawn }))

it.skipIf(process.platform === 'win32')(
  'holds one preview owner across lost replies and stalled worker retirement',
  async () => {
    vi.useFakeTimers()
    const oldWorker = Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 1) })
    const newWorker = Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 1) })
    spawn.mockReturnValueOnce(oldWorker).mockReturnValueOnce(newWorker)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: storage is the fixture boundary
    const store = {
      getSettings: () => ({ deleteAgentTranscriptsWithWorkspace: false }),
      getRepos: () => [],
      getAllWorktreeMeta: () => ({})
    } as unknown as RuntimeStore
    try {
      const first = readCodexHistoryForNotice(store, 1)
      const second = readCodexHistoryForNotice(store, 2)
      releaseCodexHistoryNoticeReading(1)
      expect(oldWorker.terminate).not.toHaveBeenCalled()
      // No worker message, release from the surviving window, or exit arrives.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await first).toBeNull()
      expect(await second).toBeNull()
      expect(oldWorker.terminate).toHaveBeenCalledOnce()
      for (let windowId = 3; windowId < 13; windowId++) {
        expect(await readCodexHistoryForNotice(store, windowId)).toBeNull()
      }
      expect(spawn).toHaveBeenCalledOnce()
      oldWorker.emit('exit', 1)
      await vi.advanceTimersByTimeAsync(0)
      const recovered = readCodexHistoryForNotice(store, 13)
      newWorker.emit('message', { status: 'small' })
      newWorker.emit('exit', 0)
      expect(await recovered).toEqual({ status: 'small' })
    } finally {
      oldWorker.emit('exit', 1)
      newWorker.emit('exit', 1)
      vi.useRealTimers()
    }
  }
)
