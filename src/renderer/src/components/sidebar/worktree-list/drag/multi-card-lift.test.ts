import { describe, expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import { cloneDefaultWorkspaceStatuses } from '../../../../../../shared/workspace/status/workspace-statuses'
import { buildRows } from '../grouping/build-rows.test-fixture'
import { buildLineageRowProjection } from '../listing/lineage-row-projection'
import { getRenderRowKey } from '../listing/render-row'
import { getLiftedWorkspaceRows } from './lifted-workspace-rows'
import { buildManualOrderUpdatesForVisibleGroups } from './worktree-manual-order'
import { computeWorktreeSidebarDropPreview } from './worktree-sidebar-drop-preview'

const repo = (id: string) => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: '#999',
  addedAt: 1
})
const card = (id: string, order: number) =>
  makeWorktree({ id, repoId: id[0]!, instanceId: `${id}#1`, displayName: id, manualOrder: -order })
const key = (id: string) => getWorktreeHostIdentity({ id, hostId: undefined })

// Project a: a1, a2 with children a3 and a4, a5. Project b: b1, b2.
const cards = ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2'].map(card)
const lineage = Object.fromEntries(
  ['a3', 'a4'].map((id): [string, WorktreeLineage] => [
    id,
    {
      worktreeId: id,
      worktreeInstanceId: `${id}#1`,
      parentWorktreeId: 'a2',
      parentWorktreeInstanceId: 'a2#1',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
  ])
)
const rows = buildRows(
  'repo',
  cards,
  new Map([repo('a'), repo('b')].map((entry) => [entry.id, entry])),
  null,
  new Set(),
  undefined,
  cloneDefaultWorkspaceStatuses(),
  'manual',
  lineage,
  new Map(cards.map((entry) => [entry.id, entry])),
  true
)
const projection = buildLineageRowProjection(rows, 'repo', false)

function lifted(ids: string[], slot: string | null) {
  const found = getLiftedWorkspaceRows(rows, projection, {
    identities: ids.map(key),
    slot: slot && key(slot)
  })
  return Object.fromEntries(
    rows.flatMap((row) => {
      const space = found.get(getRenderRowKey(row))
      return row.type === 'item' && space !== undefined ? [[row.worktree.id, space]] : []
    })
  )
}

describe('dragging several workspace cards', () => {
  it('takes each moving card out with its children, in every project, and keeps the grabbed slot', () => {
    expect(lifted(['a2', 'b1'], 'b1')).toEqual({ a2: 0, a3: 0, a4: 0 })
    expect(lifted(['a2', 'b1'], null)).toEqual({ a2: 0, a3: 0, a4: 0, b1: 0 })
    // A parent picked up with the child being dragged leaves without it.
    expect(lifted(['a2', 'a3', 'a4'], 'a4')).toEqual({ a2: 0, a3: 0 })
    // The last child leaves the space that closes its parent's card.
    expect(lifted(['a3', 'a4'], 'a3')).toEqual({ a4: 13 })
  })

  it('finds the slot among the cards left, as an index into the whole group', () => {
    const groupIds = ['c1', 'c2', 'c3', 'c4', 'c5']
    // c1 and c4 are in hand with c2: c2's empty slot, c3 and c5 fill 0–120.
    const drop = (pointerY: number) =>
      computeWorktreeSidebarDropPreview({
        pointerY,
        containerTop: 0,
        scrollTop: 0,
        groupIds,
        liftedIds: new Set(['c1', 'c4']),
        draggedIds: ['c1', 'c2', 'c4'],
        draggingWorktreeId: 'c2',
        rects: ['c2', 'c3', 'c5'].map((worktreeId, index) => ({
          worktreeId,
          groupIndex: groupIds.indexOf(worktreeId),
          top: index * 40,
          bottom: index * 40 + 40
        }))
      })
    expect(drop(100)).toMatchObject({ dropIndex: 5, dropIndicatorY: 77 })
    expect(drop(100)?.previewOffsetsByWorktreeId).toEqual(
      new Map([
        ['c3', -40],
        ['c5', -40]
      ])
    )
    expect(drop(60)).toMatchObject({ dropIndex: 4, dropIndicatorY: 37 })
    expect(drop(10)).toMatchObject({ dropIndex: 1, dropIndicatorY: 0 })
  })

  it('reorders only the project it drops in, at the slot shown', () => {
    const { updates } = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: 'a', worktreeIds: ['a1', 'a2', 'a3'] },
        { key: 'b', worktreeIds: ['b1', 'b2', 'b3'] },
        { key: 'c', worktreeIds: ['c1', 'c2'] }
      ],
      sourceGroupKey: 'b',
      draggedIds: ['a2', 'b1', 'c1'],
      dropIndex: 3,
      now: 0,
      rankByWorktreeId: new Map(
        ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'c1', 'c2'].map((id, index) => [
          id,
          8000 - index * 1000
        ])
      ),
      allWorktreeIds: ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'c1', 'c2']
    })
    // Between b3 (3000) and c1 (2000).
    expect(updates).toEqual(new Map([['b1', { manualOrder: 2500 }]]))
  })
})
