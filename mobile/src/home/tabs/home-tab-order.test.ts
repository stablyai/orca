import { expect, it, vi } from 'vitest'
import { decodeHomeTabOrder } from './home-tab-order'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

const decode = (order: readonly string[]) => decodeHomeTabOrder(JSON.stringify(order))

// A wrong read drops the owner's arrangement or leaves a tab with no way to open it.
it('gives an order saved by Reset before Workspaces was a tab the new default', () => {
  expect(
    decode(['bots', 'agents', 'activity', 'usage', 'automations', 'tasks', 'artifacts'])
  ).toEqual([
    'bots',
    'agents',
    'workspaces',
    'activity',
    'fleet',
    'usage',
    'automations',
    'tasks',
    'artifacts'
  ])
})

it('keeps the bar an owner arranged before Workspaces was a tab, with Workspaces first under More', () => {
  expect(
    decode(['usage', 'agents', 'tasks', 'bots', 'usage', 'gone', 'activity', 'automations'])
  ).toEqual([
    'usage',
    'agents',
    'tasks',
    'workspaces',
    'bots',
    'activity',
    'automations',
    'artifacts',
    'fleet'
  ])
})

it('leaves an order that already places Workspaces alone', () => {
  const own = [
    'workspaces',
    'activity',
    'bots',
    'agents',
    'usage',
    'automations',
    'tasks',
    'artifacts'
  ]
  expect(decode(own)).toEqual([...own, 'fleet'])
})
