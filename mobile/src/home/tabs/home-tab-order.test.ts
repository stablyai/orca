import { describe, expect, it, vi } from 'vitest'
import { decodeHomeTabOrder, withListedOrder } from './home-tab-order'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

describe('saved tab order', () => {
  it('keeps the saved order, dropping unknown and repeated ids and appending ones it predates', () => {
    expect(decodeHomeTabOrder('["tasks","gone","bots","tasks",4,"usage"]')).toEqual([
      'tasks',
      'bots',
      'usage',
      'agents',
      'fleet',
      'activity',
      'automations',
      'artifacts'
    ])
  })

  it.each([null, '', '{', '{"a":1}'])('falls back to the default order for %j', (raw) => {
    expect(decodeHomeTabOrder(raw)).toEqual([
      'bots',
      'agents',
      'fleet',
      'usage',
      'activity',
      'automations',
      'tasks',
      'artifacts'
    ])
  })

  it('keeps an unlisted destination in its place when the listed ones move', () => {
    expect(
      withListedOrder(
        ['bots', 'agents', 'usage', 'activity', 'artifacts', 'automations', 'tasks'],
        ['tasks', 'bots', 'agents', 'usage', 'activity', 'automations']
      )
    ).toEqual(['tasks', 'bots', 'agents', 'usage', 'artifacts', 'activity', 'automations'])
  })
})
