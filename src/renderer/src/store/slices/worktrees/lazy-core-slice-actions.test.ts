import { describe, expect, it, vi } from 'vitest'
import { createLazyActionGroup } from './lazy-core-slice-actions'

function createLoggedAction(load: (log: string[]) => Promise<void>) {
  const log: string[] = []
  const deferred = createLazyActionGroup(async () => {
    await load(log)
    return {
      run: async (name: string) => {
        log.push(name)
        if (name === 'outer') {
          // Nested calls inside a replayed cold call must run inline, as they did eagerly.
          void run('nested')
        }
        return name
      }
    }
  })
  const run = deferred((actions) => actions.run)
  return { log, run }
}

describe('createLazyActionGroup', () => {
  it('keeps call order while cold, runs nested and warm calls synchronously', async () => {
    const { log, run } = createLoggedAction(async () => {})

    const cold = [run('outer'), run('second')]
    expect(log).toEqual([])
    await Promise.all(cold)
    expect(log).toEqual(['outer', 'nested', 'second'])

    void run('warm')
    expect(log.at(-1)).toBe('warm')
  })

  it('keeps call order across a load that needs retries', async () => {
    let attempts = 0
    const { log, run } = createLoggedAction(async () => {
      attempts += 1
      if (attempts < 3) {
        throw new Error('chunk load failed')
      }
    })

    const first = run('first')
    await vi.waitFor(() => expect(attempts).toBe(2), { timeout: 5_000 })
    await Promise.all([first, run('second')])
    expect(log).toEqual(['first', 'second'])
  })

  it('settles every waiting call once retries run out, then loads afresh', async () => {
    let failuresLeft = 3
    const deferred = createLazyActionGroup(async () => {
      if (failuresLeft > 0) {
        failuresLeft -= 1
        throw new TypeError('Failed to fetch dynamically imported module: chunk.js')
      }
      return { run: async (name: string) => name }
    })
    const settled = deferred(
      (actions) => actions.run,
      (error, [name]) => `${name}: ${String(error)}`
    )
    const rejecting = deferred((actions) => actions.run)
    const reason = 'TypeError: Failed to fetch dynamically imported module: chunk.js'

    await expect(
      Promise.allSettled([settled('settled'), rejecting('rejected')])
    ).resolves.toMatchObject([
      { status: 'fulfilled', value: `settled: ${reason}` },
      { status: 'rejected', reason: new TypeError(reason.replace('TypeError: ', '')) }
    ])
    await expect(settled('later')).resolves.toBe('later')
  })
})
