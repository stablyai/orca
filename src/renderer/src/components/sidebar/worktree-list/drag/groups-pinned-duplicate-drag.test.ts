import { describe, expect, it } from 'vitest'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import { PINNED_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeDragGroupKeys, getWorktreeDragGroups } from './groups'
import { getWorktreeDragUnitGroups } from './worktree-drag-units'
import {
  buildManualOrderUpdatesForGroupDrop,
  buildManualOrderUpdatesForVisibleGroups
} from './worktree-manual-order'

const REPO_KEY = 'repo:repo'

type GroupIds = Record<string, readonly string[]>

function toDragGroups(groups: GroupIds) {
  return Object.entries(groups).map(([key, worktreeIds]) => ({ key, worktreeIds }))
}

/** Every known card from top to bottom once the drop is saved. */
function savedOrder(
  ranks: Record<string, number>,
  updates: ReadonlyMap<string, { manualOrder: number }>
): string {
  const next = new Map(Object.entries(ranks))
  for (const [id, { manualOrder }] of updates) {
    next.set(id, manualOrder)
  }
  return [...next]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .join(' ')
}

function reorder(args: {
  groups: GroupIds
  source: string
  dragged: readonly string[]
  dropIndex: number
  ranks?: Record<string, number>
  all?: readonly string[]
}) {
  const ranks = args.ranks ?? {}
  const { updates } = buildManualOrderUpdatesForVisibleGroups({
    groups: toDragGroups(args.groups),
    sourceGroupKey: args.source,
    draggedIds: args.dragged,
    dropIndex: args.dropIndex,
    now: 100_000,
    shownOrderIsSaved: true,
    rankByWorktreeId: new Map(Object.entries(ranks)),
    allWorktreeIds: args.all ?? Object.keys(ranks)
  })
  return { order: savedOrder(ranks, updates), written: [...updates.keys()] }
}

describe('pinned duplicate drag groups', () => {
  it('gives the pinned copy and the project copy their own drag group', () => {
    const repo = {
      id: 'repo',
      path: '/repo',
      displayName: 'Repo',
      badgeColor: '#000000',
      addedAt: 1
    }
    const worktree = makeWorktree({ id: 'wt-1', repoId: repo.id, instanceId: 'wt-1#1' })
    const item = (rowKey: string, sectionKey: string): HostSectionRow => ({
      type: 'item',
      rowKey,
      sectionKey,
      worktree,
      repo,
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: true,
      lineageChildCount: 0
    })
    const rows: HostSectionRow[] = [
      { type: 'header', key: PINNED_GROUP_KEY, count: 1, icon: { kind: 'pinned' } },
      item('pinned:wt-1', PINNED_GROUP_KEY),
      { type: 'header', key: REPO_KEY, count: 1, icon: { kind: 'project' }, repo },
      item('natural:wt-1', REPO_KEY)
    ]
    const id = getWorktreeHostIdentity(worktree)
    const expected = [
      { key: PINNED_GROUP_KEY, worktreeIds: [id] },
      { key: REPO_KEY, worktreeIds: [id] }
    ]
    expect(getWorktreeDragGroups(rows)).toMatchObject(expected)
    expect(getWorktreeDragUnitGroups(rows)).toMatchObject(expected)
    expect([...getWorktreeDragGroupKeys(rows)]).toEqual([
      ['pinned:wt-1', PINNED_GROUP_KEY],
      ['natural:wt-1', REPO_KEY]
    ])
  })
})

describe('reordering while a pinned card is listed twice', () => {
  const threeProjects = {
    groups: {
      [PINNED_GROUP_KEY]: ['a1', 'b1', 'c1'],
      'repo:a': ['a1', 'a2'],
      'repo:b': ['b1', 'b2'],
      'repo:c': ['c1', 'c2']
    },
    ranks: { a1: 6000, a2: 4500, b1: 4000, b2: 3000, c1: 2000, c2: 1000 }
  }

  it('rewrites one card for a pinned drag across three projects', () => {
    expect(
      reorder({ ...threeProjects, source: PINNED_GROUP_KEY, dragged: ['c1'], dropIndex: 1 })
    ).toEqual({ order: 'a1 c1 a2 b1 b2 c2', written: ['c1'] })
  })

  it('rewrites one card for a project drag below a pinned neighbor', () => {
    expect(reorder({ ...threeProjects, source: 'repo:b', dragged: ['b1'], dropIndex: 2 })).toEqual({
      order: 'a1 a2 b2 b1 c1 c2',
      written: ['b1']
    })
  })

  it('keeps a card dropped last in Pinned above lower cards of its project', () => {
    const groups = { [PINNED_GROUP_KEY]: ['a', 'b'], [REPO_KEY]: ['a', 'x'] }
    const drag = { groups, source: PINNED_GROUP_KEY, dragged: ['a'], dropIndex: 2 }
    expect(reorder({ ...drag, ranks: { a: 3000, b: 2000, x: 1900 } })).toEqual({
      order: 'b a x',
      written: ['a']
    })
    expect(reorder({ ...drag, ranks: { a: 3000, b: 2000, x: 1999.5 } })).toEqual({
      order: 'b x a',
      written: ['a']
    })
  })

  it('keeps hidden and untouched cards in order when every rank is rewritten', () => {
    expect(
      reorder({
        groups: { [PINNED_GROUP_KEY]: ['p'], [REPO_KEY]: ['p', 'q', 'r'] },
        source: REPO_KEY,
        dragged: ['r'],
        dropIndex: 1,
        all: ['p', 'hidden', 'q', 'r']
      }).order
    ).toBe('p hidden r q')
    expect(
      reorder({
        groups: { [PINNED_GROUP_KEY]: ['a', 'b'], [REPO_KEY]: ['a', 'x', 'b'] },
        source: PINNED_GROUP_KEY,
        dragged: ['a'],
        dropIndex: 2,
        all: ['a', 'x', 'b']
      }).order
    ).toBe('x b a')
  })

  it('keeps every project in order when a first pinned drag rewrites every rank', () => {
    expect(
      reorder({
        groups: { ...threeProjects.groups, [PINNED_GROUP_KEY]: ['b1', 'a1', 'c1'] },
        source: PINNED_GROUP_KEY,
        dragged: ['c1'],
        dropIndex: 0,
        all: ['b1', 'a1', 'a2', 'b2', 'c1', 'c2']
      }).order
    ).toBe('c1 b1 a1 a2 b2 c2')
  })

  it('saves the dropped Pinned order when its project nests a card under its parent', () => {
    expect(
      reorder({
        groups: {
          [PINNED_GROUP_KEY]: ['x', 'child', 'y'],
          [REPO_KEY]: ['parent', 'child', 'x', 'y']
        },
        source: PINNED_GROUP_KEY,
        dragged: ['y'],
        dropIndex: 1,
        all: ['parent', 'x', 'child', 'y']
      }).order
    ).toBe('parent x y child')
  })

  it('keeps a card dropped first in its project below the pinned cards above it', () => {
    expect(
      reorder({
        groups: {
          [PINNED_GROUP_KEY]: ['a1', 'b1', 'b2'],
          'repo:a': ['a1', 'a2'],
          'repo:b': ['b1', 'b2'],
          'repo:c': ['c1']
        },
        source: 'repo:b',
        dragged: ['b2'],
        dropIndex: 0,
        ranks: { a1: 6000, a2: 4500, b1: 4000, b2: 3000, c1: 2000 }
      })
    ).toEqual({ order: 'a1 a2 b2 b1 c1', written: ['b2'] })
  })

  it('moves only the source group cards of a selection that spans groups', () => {
    expect(
      reorder({
        groups: { [PINNED_GROUP_KEY]: ['a', 'b', 'c'], 'repo:other': ['x', 'a'] },
        source: PINNED_GROUP_KEY,
        dragged: ['c', 'x'],
        dropIndex: 1,
        ranks: { a: 6000, b: 5000, c: 4000, x: 3000 }
      })
    ).toEqual({ order: 'a c b x', written: ['c'] })
  })
})

describe('status drops while a pinned card is listed twice', () => {
  it('ranks the card inside the target lane and keeps the source lane order', () => {
    const ranks = { a: 3000, b: 2000, x: 1000 }
    const { updates } = buildManualOrderUpdatesForGroupDrop({
      groups: toDragGroups({
        [PINNED_GROUP_KEY]: ['b', 'a'],
        'status:todo': ['a', 'b'],
        'status:doing': ['x']
      }),
      targetGroupKey: 'status:doing',
      sourceGroupKey: 'status:todo',
      draggedIds: ['a', 'b'],
      dropIndex: 1,
      now: 100_000,
      rankByWorktreeId: new Map(Object.entries(ranks)),
      allWorktreeIds: ['a', 'b', 'x']
    })
    expect(savedOrder(ranks, updates)).toBe('x a b')
  })
})
