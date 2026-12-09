import { expect, it } from 'vitest'
import { botSidebarManualSlots } from '../../../../shared/bots/bot-sidebar-manual-slots'
import { getProjectGroupTabOrderUpdatesForSidebarDrop } from '../sidebar/worktree-list/drag/project-group-header-drop'

it('reserves pinned saved slots through a drop, so unpin only removes the presentation overlay', () => {
  const saved = ['c', 'a', 'b', 'd'].map((id, sidebarOrder) => ({
    id,
    sidebarOrder,
    pinned: id === 'b'
  }))
  const { ids, slots } = botSidebarManualSlots(saved, new Set(saved.map((row) => row.id)))
  expect(ids).toEqual(['c', 'a', 'd'])
  expect(slots).toEqual([0, 1, 3])
  const changes = getProjectGroupTabOrderUpdatesForSidebarDrop({
    sidebarProjectGroupHeaderIds: ids,
    draggedGroupId: 'd',
    sidebarDropIndex: 1,
    projectGroupById: new Map(ids.map((id, tabOrder) => [id, { parentGroupId: null, tabOrder }]))
  })
  for (const change of changes) {
    saved.find((row) => row.id === change.groupId)!.sidebarOrder = slots[change.tabOrder]!
  }
  expect(saved.find((row) => row.id === 'b')!.sidebarOrder).toBe(2)
  expect(saved.sort((a, b) => a.sidebarOrder - b.sidebarOrder).map((row) => row.id)).toEqual([
    'c',
    'd',
    'b',
    'a'
  ])
  expect(
    botSidebarManualSlots(
      [
        { id: 'b', pinned: true },
        { id: 'a', pinned: false }
      ],
      new Set(['a', 'b'])
    )
  ).toEqual({ ids: [], slots: [] })
})
