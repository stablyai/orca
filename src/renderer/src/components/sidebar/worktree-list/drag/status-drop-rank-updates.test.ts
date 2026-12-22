import { describe, expect, it } from 'vitest'
import { rankUpdatesForStatusDrop } from './status-drop-rank-updates'
import { buildManualOrderUpdatesForGroupDrop } from './worktree-manual-order'

describe('rankUpdatesForStatusDrop', () => {
  it.each([
    {
      when: 'every card has a saved rank',
      ranks: { A: 5000, B: 4000, X: 1000 },
      unsavedId: '',
      todo: ['A', 'B'],
      doing: ['X'],
      to: 'todo',
      dropIndex: 1,
      expected: 4500
    },
    {
      when: 'a destination card has no saved rank',
      ranks: { A: 5000, B: 4000, X: 1000 },
      unsavedId: 'B',
      todo: ['A', 'B'],
      doing: ['X'],
      to: 'todo',
      dropIndex: 1,
      expected: 4500
    },
    {
      when: 'a lower-ranked source card precedes it',
      ranks: { C: 3000, X: 2000, Y: 1000 },
      unsavedId: '',
      todo: ['X', 'Y'],
      doing: ['C'],
      to: 'doing',
      dropIndex: 0,
      expected: 4000
    }
  ])(
    'writes only the dragged card when $when',
    ({ ranks, unsavedId, todo, doing, to, dropIndex, expected }) => {
      const effective = new Map(Object.entries(ranks))
      const drop = buildManualOrderUpdatesForGroupDrop({
        groups: [
          { key: 'status:todo', worktreeIds: todo },
          { key: 'status:doing', worktreeIds: doing }
        ],
        targetGroupKey: `status:${to}`,
        sourceGroupKey: to === 'todo' ? 'status:doing' : 'status:todo',
        draggedIds: ['X'],
        dropIndex,
        now: 10000,
        rankByWorktreeId: new Map([...effective].filter(([id]) => id !== unsavedId)),
        allWorktreeIds: [...effective.keys()]
      })
      const written = rankUpdatesForStatusDrop({
        orderedIds: drop.orderedIds,
        draggedIds: ['X'],
        targetGroupIds: to === 'todo' ? todo : doing,
        rankByWorktreeId: effective,
        now: 10000,
        updates: drop.updates
      })
      expect([...written]).toEqual([['X', { manualOrder: expected }]])
    }
  )
})
