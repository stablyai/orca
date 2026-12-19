import { describe, expect, it } from 'vitest'
import {
  createNeedsOmarAlerts,
  inQuietHours
} from '../../resources/plugins/launch/quibo.quibo-factory/worker/alerts.mjs'

const item = (key) => ({ key, title: key, detail: 'waiting' })

describe('quibo-factory needs-you alerts', () => {
  it('announces each entry once across restarts and read failures', async () => {
    const stored = new Map()
    const sent = []
    const orca = {
      host: { has: () => true, call: async (_method, params) => sent.push(params.title) },
      settings: { get: async () => false },
      storage: {
        get: async (key) => stored.get(key) ?? null,
        set: async (key, value) => void stored.set(key, value)
      }
    }
    let queue
    const check = () => createNeedsOmarAlerts(orca, async () => queue)()
    const read = async (keys, failed = {}) => {
      queue = { items: keys.map(item), failed: { factory: false, agents: false, ...failed } }
      await check()
    }

    await read(['ticket:1'])
    await read(['ticket:1', 'agent:a'])
    await read(['agent:a'], { factory: true })
    await read(['ticket:1', 'agent:a'])
    await read(['agent:a'])
    await read(['ticket:1', 'agent:a', 'message:2'])

    expect(sent).toEqual(['agent:a', '2 items need you'])
  })

  it('keeps quiet hours across midnight', () => {
    const at = (hour) => inQuietHours(new Date(2026, 0, 1, hour, 0), '22:00', '08:00')

    expect([at(21), at(22), at(3), at(8)]).toEqual([false, true, true, false])
  })
})
