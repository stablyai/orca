import { describe, expect, it } from 'vitest'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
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

  it.each([
    { when: 'it has a saved rank', unsavedId: '', pending: 3500 },
    { when: 'it has only a sortOrder rank', unsavedId: 'X', pending: 7000 }
  ])('saves a card that already fits at its current rank when $when', ({ unsavedId, pending }) => {
    // P is pinned. H is hidden: no group lists it, and it ranks between X and the sparse midpoint.
    const effective = new Map(Object.entries({ P: 6000, A: 5000, H: 3200, X: 3000, B: 2000 }))
    const todo = ['P', 'A', 'B']
    const drop = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: ['P'] },
        { key: 'status:todo', worktreeIds: todo },
        { key: 'status:doing', worktreeIds: ['X'] }
      ],
      targetGroupKey: 'status:todo',
      sourceGroupKey: 'status:doing',
      draggedIds: ['X'],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: new Map([...effective].filter(([id]) => id !== unsavedId)),
      allWorktreeIds: [...effective.keys()]
    })
    expect(drop.updates.get('X')).toEqual({ manualOrder: pending })
    const written = rankUpdatesForStatusDrop({
      orderedIds: drop.orderedIds,
      draggedIds: ['X'],
      targetGroupIds: todo,
      rankByWorktreeId: effective,
      now: 10000,
      updates: drop.updates
    })
    expect([...written]).toEqual([['X', { manualOrder: 3000 }]])
  })

  it('keeps the dragged card between neighbors when no rank fits between them', () => {
    const ranks = new Map([
      ['A', 1800000000000],
      ['B', 1799999999999.9998],
      ['X', 1000]
    ])
    const written = rankUpdatesForStatusDrop({
      orderedIds: ['A', 'X', 'B'],
      draggedIds: ['X'],
      targetGroupIds: ['A', 'B'],
      rankByWorktreeId: ranks,
      now: 10000,
      updates: new Map([['X', { manualOrder: 4500 }]])
    })
    const next = new Map(ranks)
    for (const [id, update] of written) {
      next.set(id, update.manualOrder)
    }
    expect(next.get('A')).toBeGreaterThan(next.get('X')!)
    expect(next.get('X')).toBeGreaterThan(next.get('B')!)
  })
})
