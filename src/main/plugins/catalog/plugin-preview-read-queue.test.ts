import { describe, expect, it } from 'vitest'
import { PluginPreviewReadQueue } from './plugin-preview-read-queue'

/** Loads that settle only when the test says so, recorded in the order they started. */
function controlledLoads() {
  const started: string[] = []
  const runs = new Map<string, PromiseWithResolvers<string>>()
  return {
    started,
    load: (key: string) => () => {
      started.push(key)
      const run = Promise.withResolvers<string>()
      runs.set(key, run)
      return run.promise
    },
    settle: async (key: string, outcome: 'ok' | 'fail') => {
      const run = runs.get(key)
      if (outcome === 'ok') {
        run?.resolve(`tree:${key}`)
      } else {
        run?.reject(new Error(`timed out: ${key}`))
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
}

describe('PluginPreviewReadQueue', () => {
  it('shares identical reads and runs at most two at once, opened pages before hovers', async () => {
    const queue = new PluginPreviewReadQueue<string>({ maxRunning: 2, maxKept: 8, keepMs: 1000 })
    const loads = controlledLoads()
    const read = (key: string, priority: 'open' | 'prefetch') =>
      queue.read(key, { priority, keep: true }, loads.load(key))

    const first = read('a', 'prefetch')
    const firstAgain = read('a', 'open')
    void read('b', 'prefetch')
    void read('c', 'prefetch')
    void read('d', 'prefetch')
    void read('e', 'open')
    // Why: a page opened on a plugin a hover already queued moves that read ahead too.
    void read('d', 'open')
    expect(loads.started).toEqual(['a', 'b'])

    await loads.settle('a', 'ok')
    await expect(first).resolves.toBe('tree:a')
    await expect(firstAgain).resolves.toBe('tree:a')
    expect(loads.started).toEqual(['a', 'b', 'd'])

    await loads.settle('b', 'ok')
    expect(loads.started).toEqual(['a', 'b', 'd', 'e'])
    await loads.settle('d', 'ok')
    expect(loads.started).toEqual(['a', 'b', 'd', 'e', 'c'])
  })

  it('reuses a success until it expires but never a failure or an unkept read', async () => {
    let now = 0
    const queue = new PluginPreviewReadQueue<string>({
      maxRunning: 2,
      maxKept: 8,
      keepMs: 1000,
      now: () => now
    })
    const loads = controlledLoads()
    const read = (key: string, keep = true) =>
      queue.read(key, { priority: 'open', keep }, loads.load(key))

    const failed = expect(read('pinned')).rejects.toThrow('timed out: pinned')
    await loads.settle('pinned', 'fail')
    await failed

    const retried = read('pinned')
    expect(loads.started).toEqual(['pinned', 'pinned'])
    await loads.settle('pinned', 'ok')
    await expect(retried).resolves.toBe('tree:pinned')
    now = 999
    await expect(read('pinned')).resolves.toBe('tree:pinned')
    expect(loads.started).toEqual(['pinned', 'pinned'])

    now = 1000
    void read('pinned')
    const branch = read('branch', false)
    await loads.settle('branch', 'ok')
    await expect(branch).resolves.toBe('tree:branch')
    void read('branch', false)
    expect(loads.started).toEqual(['pinned', 'pinned', 'pinned', 'branch', 'branch'])
  })
})
