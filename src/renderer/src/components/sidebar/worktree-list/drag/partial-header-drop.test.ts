import { expect, it } from 'vitest'
import { getProjectGroupTabOrderUpdatesForSidebarDrop } from './project-group-header-drop'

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
