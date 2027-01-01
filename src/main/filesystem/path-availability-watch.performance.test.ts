// Incident (#91260): folders on a dead network mount never answer. Four of them held all four Node
// file threads and stopped every file read.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Worker } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import type * as WorkerThreadSpawn from '../worker-threads/worker-thread-spawn'
import { watchForPathAvailability } from './path-availability-watch'

const mainLooks = vi.hoisted((): string[] => [])
const threads: Worker[] = []
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof FsPromises>()
  return {
    ...actual,
    stat: (path: string) => {
      mainLooks.push(path)
      return actual.stat(path)
    }
  }
})
// Blocks the look's own thread the way a dead mount does.
const HANG = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)'
vi.mock('../worker-threads/worker-thread-spawn', async (original) => {
  const actual = await original<typeof WorkerThreadSpawn>()
  return {
    ...actual,
    spawnWorkerThread: (
      source: string,
      options: Parameters<typeof actual.spawnWorkerThread>[1]
    ) => {
      // An async stat there would use the same four file threads as the app.
      expect(source).toContain('statSync(path)')
      const look = `(/dead-\\d$/.test(path) && ${HANG}, statSync(path))`
      const thread = actual.spawnWorkerThread(source.replace('statSync(path)', look), options)
      threads.push(thread)
      return thread
    }
  }
})

it('sees a returning folder and uses no file thread while four others hang', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const root = mkdtempSync(join(tmpdir(), 'orca-missing-path-'))
  const deadReady = vi.fn()
  const stops = [0, 1, 2, 3].map((i) =>
    watchForPathAvailability(join(root, `dead-${i}`), deadReady)
  )
  const back = join(root, 'back')
  const seen = vi.fn()
  stops.push(watchForPathAvailability(back, seen))
  mkdirSync(back)
  try {
    for (let turns = 0; seen.mock.calls.length === 0 && turns < 100_000; turns++) {
      await vi.advanceTimersByTimeAsync(1)
      await nextTurn()
    }
    expect(seen).toHaveBeenCalledOnce()
    expect(threads).toHaveLength(5)
    expect(mainLooks).toEqual([])
    expect(deadReady).not.toHaveBeenCalled()
  } finally {
    stops.forEach((stop) => stop())
    vi.useRealTimers()
    await Promise.all(threads.map((thread) => thread.terminate()))
    rmSync(root, { recursive: true, force: true })
  }
})
