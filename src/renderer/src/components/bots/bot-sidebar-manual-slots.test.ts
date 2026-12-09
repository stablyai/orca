import { expect, it } from 'vitest'
import {
  botSidebarDropWrites,
  botSidebarManualSlots
} from '../../../../shared/bots/bot-sidebar-manual-slots'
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
})
import { commitProjectGroupHeaderDragDrop } from '../sidebar/worktree-list/drag/project-group-header-drag-commit'

it.each([
  {
    name: 'absent pin key',
    rows: ['a', 'b', 'c', 'd'].map((id) => ({ id, pinned: false })),
    source: 'a',
    drop: 2,
    expected: ['b', 'a', 'c', 'd']
  },
  {
    name: 'first list with pin',
    rows: ['a', 'b', 'c', 'd'].map((id) => ({ id, pinned: id === 'c' })),
    source: 'a',
    drop: 2,
    expected: ['b', 'a', 'c', 'd']
  },
  {
    name: 'new bot and remote duplicate ranks',
    rows: [
      { id: 'local/new', pinned: false },
      { id: 'local/pin', pinned: true, sidebarOrder: 0 },
      { id: 'remote/b', pinned: false, sidebarOrder: 0 },
      { id: 'remote/c', pinned: false, sidebarOrder: 1 }
    ],
    source: 'remote/c',
    drop: 1,
    expected: ['local/new', 'local/pin', 'remote/c', 'remote/b']
  }
])(
  'normalizes saved slots through the batch drop connection: $name',
  ({ rows, source, drop, expected }) => {
    const manual = botSidebarManualSlots(rows, new Set(rows.map((row) => row.id)))
    const writes: { id: string; sidebarOrder: number }[] = []
    commitProjectGroupHeaderDragDrop({
      session: { groupId: source, sidebarProjectGroupHeaderIds: manual.ids },
      sidebarDropIndex: drop,
      projectGroupById: new Map(
        manual.ids.map((id, index) => [
          id,
          { parentGroupId: null, tabOrder: manual.tabOrders[index]! }
        ])
      ),
      onCommitProjectGroupTabOrder: () => {
        throw new Error('must use batch connection')
      },
      onCommitProjectGroupTabOrders: (updates) =>
        writes.push(...botSidebarDropWrites(manual, updates))
    })
    const ranks = new Map(writes.map((row) => [row.id, row.sidebarOrder]))
    expect(ranks.size).toBe(rows.length)
    expect(rows.map((row) => row.id).sort((a, b) => ranks.get(a)! - ranks.get(b)!)).toEqual(
      expected
    )
  }
)
