import { expect, it, vi } from 'vitest'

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

async function expectRoundTrip<T>(
  key: string,
  raw: string,
  value: T,
  load: () => Promise<T>,
  save: (next: T) => Promise<void>
): Promise<void> {
  stored.clear()
  stored.set(key, raw)
  expect(await load()).toEqual(value)
  stored.clear()
  await save(value)
  expect([...stored]).toEqual([[key, raw]])
}

// The bytes shipped builds wrote; an update must read them and keep writing the same.
it('reads and rewrites the bytes older builds saved', async () => {
  await expectRoundTrip(
    'orca:hostSidebarWidth',
    '412',
    412,
    loadHostSidebarWidth,
    saveHostSidebarWidth
  )
  await expectRoundTrip('orca:hostDockWidth', '300', 300, loadHostDockWidth, saveHostDockWidth)
  await expectRoundTrip(
    'orca:pins:host-a',
    '["repo::/w/a","b"]',
    new Set(['repo::/w/a', 'b']),
    () => loadPinnedIds('host-a'),
    (ids) => savePinnedIds('host-a', ids)
  )
  await expectRoundTrip(
    'orca:appUpdate:keptRetiredAppAt',
    '1766534400000',
    1766534400000,
    loadKeptRetiredAppAt,
    saveKeptRetiredAppAt
  )
  await expectRoundTrip(
    'orca:agentListView',
    '{"groupBy":"desktop","showWorkers":true,"unreadOnly":true}',
    { groupBy: 'desktop', projects: [], showWorkers: true, unreadOnly: true },
    loadAgentListView,
    saveAgentListView
  )
  // Status was the default once: unmarked it moves to None, and picked since then it stays.
  stored.set('orca:agentListView', '{"groupBy":"status","showWorkers":false,"unreadOnly":false}')
  const moved = await loadAgentListView()
  expect(moved).toEqual({ groupBy: 'none', projects: [], showWorkers: false, unreadOnly: false })
  await saveAgentListView({ ...moved, groupBy: 'status' })
  expect((await loadAgentListView()).groupBy).toBe('status')
  await expectRoundTrip(
    'orca:notificationDeliveryPreferences',
    '{"onlyWhenDesktopAway":false,"onlyWhenAgentNeedsInput":true,"sound":false,"suppressWhileViewing":false}',
    {
      onlyWhenDesktopAway: false,
      onlyWhenAgentNeedsInput: true,
      sound: false,
      suppressWhileViewing: false
    },
    loadNotificationDeliveryPreferences,
    saveNotificationDeliveryPreferences
  )
})
