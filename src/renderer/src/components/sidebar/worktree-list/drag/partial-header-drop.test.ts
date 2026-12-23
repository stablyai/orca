import { expect, it } from 'vitest'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { compareProjectGroups } from '../../../../../../shared/sidebar-list/sections/project-group-tree'
import {
  getProjectGroupsInSidebarOrder,
  getProjectGroupTabOrderUpdatesForSidebarDrop
} from './project-group-header-drop'

const drop = (parentGroupId: string | null, ranks: Record<string, number>, savedOrder: string) => {
  const groups = new Map(
    savedOrder.split(' ').map((id) => [id, { parentGroupId, tabOrder: ranks[id] ?? -1 }])
  )
  for (const { groupId, tabOrder } of getProjectGroupTabOrderUpdatesForSidebarDrop({
    sidebarProjectGroupHeaderIds: ['b', 'd', 'e'],
    draggedGroupId: 'e',
    sidebarDropIndex: 0,
    projectGroupById: groups
  })) {
    groups.set(groupId, { parentGroupId, tabOrder })
  }
  return [...groups]
    .sort(([, left], [, right]) => left.tabOrder - right.tabOrder)
    .map(([id]) => id)
    .join(' ')
}

// The window lists b, d and e. The bots of a second window use this too.
it.each([null, 'parent'])('reorders among the places of what other windows list: %s', (parent) => {
  expect(drop(parent, { a: 0, b: 1, c: 2, d: 3, e: 4 }, 'a b c d e')).toBe('a e c b d')
  expect(drop(parent, {}, 'a b c d e')).toBe('a e c b d')
})

it('keeps hidden groups with equal ranks in the order the sidebar shows them', () => {
  const group = (name: string): ProjectGroup => ({
    id: name,
    name,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  })
  // The catalog's own order puts Item 10 first.
  const groups = ['A', 'E', 'Item 10', 'Item 2'].map(group)
  const updates = getProjectGroupTabOrderUpdatesForSidebarDrop({
    sidebarProjectGroupHeaderIds: ['A', 'E'],
    draggedGroupId: 'E',
    sidebarDropIndex: 0,
    projectGroupById: getProjectGroupsInSidebarOrder(groups)
  })
  const ranks = new Map(updates.map(({ groupId, tabOrder }) => [groupId, tabOrder]))
  const saved = groups.map((entry) => ({ ...entry, tabOrder: ranks.get(entry.id) ?? 0 }))

  expect(saved.sort(compareProjectGroups).map(({ id }) => id)).toEqual([
    'E',
    'A',
    'Item 2',
    'Item 10'
  ])
})
