import { describe, expect, it } from 'vitest'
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

  it('retries the load after a rejected import', async () => {
    let attempts = 0
    const { log, run } = createLoggedAction(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('chunk load failed')
      }
    })

    await expect(run('first')).rejects.toThrow('chunk load failed')
    await expect(run('retry')).resolves.toBe('retry')
    expect(attempts).toBe(2)
    expect(log).toEqual(['retry'])
  })
})
