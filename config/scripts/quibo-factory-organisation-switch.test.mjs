import { describe, expect, it } from 'vitest'
import { createEngineSource } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine.mjs'

const organisations = JSON.stringify([
  { name: 'A', engineUrl: 'http://127.0.0.1:1', engineTokenFile: '/tmp/a' },
  { name: 'B', engineUrl: 'http://127.0.0.1:2', engineTokenFile: '/tmp/b' }
])

describe('organisation switch during a read', () => {
  it('reads again so the answer comes from the new organisation', async () => {
    const stored = new Map()
    const source = createEngineSource({
      settings: { get: async (key) => (key === 'organisations' ? organisations : undefined) },
      storage: {
        get: async (key) => stored.get(key),
        set: async (key, value) => void stored.set(key, value)
      }
    })
    const answers = []
    const result = await source.consistent(async () => {
      answers.push(await source.organisation())
      if (answers.length === 1) {
        await source.switchTo('B')
      }
      return answers.at(-1)
    })
    expect(result).toBe('http://127.0.0.1:2 /tmp/b')
    expect(answers).toEqual(['http://127.0.0.1:1 /tmp/a', 'http://127.0.0.1:2 /tmp/b'])
  })
})
