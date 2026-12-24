import { beforeEach, expect, it, vi } from 'vitest'

const stored = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => stored.get(key) ?? null,
    setItem: async (key: string, value: string) => void stored.set(key, value)
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import { loadAgentListView, saveAgentListView } from '../agents/agent-list-preferences'
import {
  loadNotificationDeliveryPreferences,
  saveNotificationDeliveryPreferences
} from '../notifications/delivery-policy/notification-delivery-preferences'
import { loadKeptRetiredAppAt, saveKeptRetiredAppAt } from './app-update-preferences'
import {
  loadHostDockWidth,
  loadHostSidebarWidth,
  loadPinnedIds,
  saveHostDockWidth,
  saveHostSidebarWidth,
  savePinnedIds
} from './preferences'

beforeEach(() => stored.clear())

// The bytes shipped builds wrote; an update must read them and keep writing the same.
it.each([
  ['orca:hostSidebarWidth', '412', loadHostSidebarWidth, saveHostSidebarWidth, 412],
  ['orca:hostDockWidth', '300', loadHostDockWidth, saveHostDockWidth, 300],
  [
    'orca:pins:host-a',
    '["repo::/w/a","b"]',
    () => loadPinnedIds('host-a'),
    (ids: Set<string>) => savePinnedIds('host-a', ids),
    new Set(['repo::/w/a', 'b'])
  ],
  [
    'orca:appUpdate:keptRetiredAppAt',
    '1766534400000',
    loadKeptRetiredAppAt,
    saveKeptRetiredAppAt,
    1766534400000
  ],
  [
    'orca:agentListView',
    '{"groupBy":"desktop","showWorkers":true,"unreadOnly":true}',
    loadAgentListView,
    saveAgentListView,
    { groupBy: 'desktop', showWorkers: true, unreadOnly: true }
  ],
  [
    'orca:notificationDeliveryPreferences',
    '{"onlyWhenDesktopAway":false,"onlyWhenAgentNeedsInput":true,"sound":false,"suppressWhileViewing":false}',
    loadNotificationDeliveryPreferences,
    saveNotificationDeliveryPreferences,
    {
      onlyWhenDesktopAway: false,
      onlyWhenAgentNeedsInput: true,
      sound: false,
      suppressWhileViewing: false
    }
  ]
])('%s reads and rewrites the bytes older builds saved', async (key, raw, load, save, value) => {
  stored.set(key, raw)
  expect(await load()).toEqual(value)
  stored.clear()
  await (save as (next: unknown) => Promise<void>)(value)
  expect([...stored]).toEqual([[key, raw]])
})
