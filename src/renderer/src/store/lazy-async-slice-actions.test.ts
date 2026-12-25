import { describe, expect, it } from 'vitest'
import { deferAsyncActions } from './lazy-async-slice-actions'

describe('deferAsyncActions', () => {
  it('retries a failed load, then shares one loaded instance across actions', async () => {
    let loads = 0
    const actions = deferAsyncActions(async () => {
      loads += 1
      if (loads === 1) {
        throw new Error('chunk load failed')
      }
      let calls = 0
      return {
        count: async (step: number) => (calls += step),
        echo: async (value: string) => value
      }
    }, ['count', 'echo'])

    await expect(actions.count(1)).rejects.toThrow('chunk load failed')
    await expect(Promise.all([actions.count(2), actions.count(3)])).resolves.toEqual([2, 5])
    await expect(actions.echo('ok')).resolves.toBe('ok')
    expect(loads).toBe(2)
  })
})
