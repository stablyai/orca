// Incident (#91260): folders on a dead network mount never answer. Four of them held all four Node file
// threads and stopped every file read; bounded, three held the permits that Git scans wait for.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { withBackgroundWorktreeFsSlot } from '../lib/worktree-background-fs-semaphore'
import type * as WorkerThreadSpawn from '../worker-threads/worker-thread-spawn'
import { watchForPathAvailability } from './path-availability-watch'

const mainLooks = vi.hoisted((): string[] => [])
let threads = 0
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
      threads += 1
      const look = `(/dead-\\d$/.test(path) && ${HANG}, statSync(path))`
      return actual.spawnWorkerThread(source.replace('statSync(path)', look), options)
    }
  }
})

it('sees a returning folder and leaves file threads and Git scan permits free while others hang', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-missing-path-'))
  const deadReady = vi.fn()
  const stops = [0, 1, 2].map((i) => watchForPathAvailability(join(root, `dead-${i}`), deadReady))
  const back = join(root, 'back')
  const seen = Promise.withResolvers<void>()
  stops.push(watchForPathAvailability(back, seen.resolve))
  try {
    // Three hung looks keep theirs, so the fourth folder gets its own.
    await expect.poll(() => threads, { timeout: 15_000 }).toBe(4)
    await withBackgroundWorktreeFsSlot(() => withBackgroundWorktreeFsSlot(async () => {}))
    mkdirSync(back)
    await seen.promise
    // Asking again for a folder whose look still hangs must not hang one more thread.
    stops[0]()
    stops[0] = watchForPathAvailability(join(root, 'dead-0'), deadReady)
    const later = Promise.withResolvers<void>()
    stops.push(watchForPathAvailability(root, later.resolve))
    await later.promise
    expect(mainLooks).toEqual([])
    expect(threads).toBe(4)
    expect(deadReady).not.toHaveBeenCalled()
  } finally {
    stops.forEach((stop) => stop())
    rmSync(root, { recursive: true, force: true })
  }
})
