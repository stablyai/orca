import { describe, expect, it } from 'vitest'
import type { TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { savedTabGroupsFromLive } from './headless-chat-tab-group-ids'

describe('savedTabGroupsFromLive', () => {
  it('keeps each group’s stored tab folders, which live mobile groups do not carry', () => {
    const stored: TabGroup[] = [
      {
        id: 'g1',
        worktreeId: 'w',
        activeTabId: 'a',
        tabOrder: ['a', 'b'],
        folders: [{ id: 'f', name: 'Workers', color: '#ec4899', tabIds: ['a', 'b'] }]
      }
    ]
    const saved = savedTabGroupsFromLive(
      'w',
      [{ id: 'g1', activeTabId: 'b', tabOrder: ['b', 'a'] }],
      [],
      stored
    )
    expect(saved).toEqual([
      {
        id: 'g1',
        worktreeId: 'w',
        activeTabId: 'b',
        tabOrder: ['b', 'a'],
        folders: [{ id: 'f', name: 'Workers', color: '#ec4899', tabIds: ['a', 'b'] }]
      }
    ])
  })
})
