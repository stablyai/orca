import { describe, expect, it } from 'vitest'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeDragGroupKeys, getWorktreeDragGroups } from './groups'
import { getWorktreeDragUnitGroups } from './worktree-drag-units'
import {
  buildManualOrderUpdatesForGroupDrop,
  buildManualOrderUpdatesForVisibleGroups
} from './worktree-manual-order'
import { rankUpdatesForStatusDrop } from './status-drop-rank-updates'
import { buildWorktreeManualOrderCatalog } from './worktree-manual-order-catalog'

const REPO = {
  id: 'repo',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: '#000000',
  addedAt: 1
}
const worktree = makeWorktree({
  id: 'wt-1',
  repoId: REPO.id,
  instanceId: 'wt-1#1',
  displayName: 'wt-1',
  manualOrder: 1
})
const worktreeKey = getWorktreeHostIdentity(worktree)
const repoSectionKey = 'repo:repo'

function duplicatePinnedRows(): HostSectionRow[] {
  return [
    {
      type: 'header',
      key: PINNED_GROUP_KEY,
      count: 1,
      icon: { kind: 'pinned' }
    },
    {
      type: 'item',
      rowKey: 'pinned:wt-1',
      sectionKey: PINNED_GROUP_KEY,
      worktree,
      repo: REPO,
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: true,
      lineageChildCount: 0
    },
    {
      type: 'header',
      key: repoSectionKey,
      count: 1,
      icon: { kind: 'project' },
      repo: REPO
    },
    {
      type: 'item',
      rowKey: 'natural:wt-1',
      sectionKey: repoSectionKey,
      worktree,
      repo: REPO,
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: true,
      lineageChildCount: 0
    }
  ]
}

describe('pinned duplicate drag groups', () => {
  it('keeps pinned-section duplicates in the pinned drag group', () => {
    const rows = duplicatePinnedRows()
    const groups = getWorktreeDragGroups(rows)
    const pinnedGroup = groups.find((group) => group.key === PINNED_GROUP_KEY)
    const repoGroup = groups.find((group) => group.key === repoSectionKey)
    expect(pinnedGroup?.worktreeIds).toEqual([worktreeKey])
    expect(repoGroup?.worktreeIds).toEqual([worktreeKey])
  })

  it('indexes pinned and natural rows under separate drag groups', () => {
    const rows = duplicatePinnedRows()
    const groupKeyByRowKey = getWorktreeDragGroupKeys(rows)
    expect(groupKeyByRowKey.get('pinned:wt-1')).toBe(PINNED_GROUP_KEY)
    expect(groupKeyByRowKey.get('natural:wt-1')).toBe(repoSectionKey)
  })

  it('builds drag units for pinned-section duplicates', () => {
    const rows = duplicatePinnedRows()
    const unitGroups = getWorktreeDragUnitGroups(rows)
    expect(unitGroups.find((group) => group.key === PINNED_GROUP_KEY)?.worktreeIds).toEqual([
      worktreeKey
    ])
  })

  it('reorders a natural group without letting duplicate pinned rows invert rank', () => {
    const wtP = makeWorktree({
      id: 'wt-p',
      repoId: REPO.id,
      instanceId: 'wt-p#1',
      displayName: 'wt-p',
      manualOrder: 3000
    })
    const wtQ = makeWorktree({
      id: 'wt-q',
      repoId: REPO.id,
      instanceId: 'wt-q#1',
      displayName: 'wt-q',
      manualOrder: 2000
    })
    const wtR = makeWorktree({
      id: 'wt-r',
      repoId: REPO.id,
      instanceId: 'wt-r#1',
      displayName: 'wt-r',
      manualOrder: 1000
    })
    const idP = getWorktreeHostIdentity(wtP)
    const idQ = getWorktreeHostIdentity(wtQ)
    const idR = getWorktreeHostIdentity(wtR)
    const rows: HostSectionRow[] = [
      { type: 'header', key: PINNED_GROUP_KEY, count: 2, icon: { kind: 'pinned' } },
      {
        type: 'item',
        rowKey: 'pinned:wt-p',
        sectionKey: PINNED_GROUP_KEY,
        worktree: wtP,
        repo: REPO,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: 0
      },
      {
        type: 'item',
        rowKey: 'pinned:wt-q',
        sectionKey: PINNED_GROUP_KEY,
        worktree: wtQ,
        repo: REPO,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: true,
        lineageChildCount: 0
      },
      { type: 'header', key: repoSectionKey, count: 3, icon: { kind: 'project' }, repo: REPO },
      {
        type: 'item',
        rowKey: 'natural:wt-p',
        sectionKey: repoSectionKey,
        worktree: wtP,
        repo: REPO,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: 0
      },
      {
        type: 'item',
        rowKey: 'natural:wt-q',
        sectionKey: repoSectionKey,
        worktree: wtQ,
        repo: REPO,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: 0
      },
      {
        type: 'item',
        rowKey: 'natural:wt-r',
        sectionKey: repoSectionKey,
        worktree: wtR,
        repo: REPO,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: true,
        lineageChildCount: 0
      }
    ]
    const groups = getWorktreeDragGroups(rows)
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups,
      sourceGroupKey: repoSectionKey,
      draggedIds: [idP],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: new Map([
        [idP, 3000],
        [idQ, 2000],
        [idR, 1000]
      ]),
      allWorktreeIds: [idP, idQ, idR]
    })
    expect(result.changed).toBe(true)
    expect(result.orderedIds).toEqual([idQ, idP, idR])
    expect(result.updates.get(idP)?.manualOrder).toBe(1500)
  })

  it('reorders inside the pinned group when duplicate natural rows exist below', () => {
    const wtP = makeWorktree({
      id: 'wt-p',
      repoId: REPO.id,
      instanceId: 'wt-p#1',
      displayName: 'wt-p',
      manualOrder: 20000
    })
    const wtQ = makeWorktree({
      id: 'wt-q',
      repoId: REPO.id,
      instanceId: 'wt-q#1',
      displayName: 'wt-q',
      manualOrder: 15000
    })
    const wtR = makeWorktree({
      id: 'wt-r',
      repoId: REPO.id,
      instanceId: 'wt-r#1',
      displayName: 'wt-r',
      manualOrder: 1000
    })
    const idP = getWorktreeHostIdentity(wtP)
    const idQ = getWorktreeHostIdentity(wtQ)
    const idR = getWorktreeHostIdentity(wtR)
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idP, idQ] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idR] }
      ],
      sourceGroupKey: PINNED_GROUP_KEY,
      draggedIds: [idQ],
      dropIndex: 0,
      now: 10000,
      rankByWorktreeId: new Map([
        [idP, 20000],
        [idQ, 15000],
        [idR, 1000]
      ]),
      allWorktreeIds: [idP, idQ, idR]
    })
    expect(result.changed).toBe(true)
    expect(result.orderedIds).toEqual([idQ, idP, idR])
    expect(result.updates.get(idQ)!.manualOrder).toBeGreaterThan(20000)
  })

  it('places an unpinned row dragged between two duplicate-pinned neighbors accurately', () => {
    const idP = 'local:wt-p#1'
    const idQ = 'local:wt-q#1'
    const idR = 'local:wt-r#1'
    const idX = 'local:wt-x#1'
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idP, idQ] },
        { key: 'repo:other', worktreeIds: [idX] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idR] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idR],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: new Map([
        [idP, 3000],
        [idX, 2500],
        [idQ, 2000],
        [idR, 1000]
      ]),
      allWorktreeIds: [idP, idX, idQ, idR]
    })
    expect(result.changed).toBe(true)
    expect(result.orderedIds).toEqual([idP, idX, idR, idQ])
    expect(result.updates.get(idR)?.manualOrder).toBe(2250)
  })

  it('keeps a pinned drag above an unpinned repo neighbor that sits between the saved ranks', () => {
    const idA = 'local:wt-a#1'
    const idB = 'local:wt-b#1'
    const idX = 'local:wt-x#1'
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA, idB] },
        { key: repoSectionKey, worktreeIds: [idA, idX] }
      ],
      sourceGroupKey: PINNED_GROUP_KEY,
      draggedIds: [idA],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: new Map([
        [idA, 3000],
        [idB, 2000],
        [idX, 1900]
      ]),
      allWorktreeIds: [idA, idB, idX]
    })
    expect(result.changed).toBe(true)
    expect(result.orderedIds).toEqual([idB, idA, idX])
    expect(result.updates.get(idA)?.manualOrder).toBe(1950)
  })

  it('preserves untouched pinned worktree order during fallback ranking when dragging in natural group', () => {
    const idP = 'local:wt-p#1'
    const idX = 'local:wt-x#1'
    const idQ = 'local:wt-q#1'
    const idR = 'local:wt-r#1'
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idP, idX] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idR] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idR],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: new Map(),
      allWorktreeIds: [idP, idX, idQ, idR]
    })
    expect(result.changed).toBe(true)
    expect(result.orderedIds).toEqual([idP, idX, idR, idQ])
    expect(result.updates.get(idP)!.manualOrder).toBeGreaterThan(
      result.updates.get(idX)!.manualOrder
    )
    expect(result.updates.get(idR)!.manualOrder).toBeGreaterThan(
      result.updates.get(idQ)!.manualOrder
    )
  })

  it('preserves pinned tail order when a displaced pinned item moves after dragged natural row', () => {
    const idP = 'local:wt-p#1'
    const idQ = 'local:wt-q#1'
    const idX = 'local:wt-x#1'
    const idR = 'local:wt-r#1'
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idQ, idX] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idR] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idR],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: new Map(),
      allWorktreeIds: [idP, idQ, idX, idR]
    })
    expect(result.changed).toBe(true)
    expect(result.orderedIds).toEqual([idP, idR, idQ, idX])
    expect(result.updates.get(idQ)!.manualOrder).toBeGreaterThan(
      result.updates.get(idX)!.manualOrder
    )
    expect(result.updates.get(idR)!.manualOrder).toBeGreaterThan(
      result.updates.get(idQ)!.manualOrder
    )
  })

  it('preserves untouched multi-pin order [Q, X, S] and sparse natural neighbors across groups', () => {
    const idP = 'local:wt-p#1'
    const idQ = 'local:wt-q#1'
    const idX = 'local:wt-x#1'
    const idS = 'local:wt-s#1'
    const idR = 'local:wt-r#1'
    const fallbackResult = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idQ, idX, idS] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idS, idR] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idR],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: new Map(),
      allWorktreeIds: [idP, idQ, idX, idS, idR]
    })
    expect(fallbackResult.orderedIds).toEqual([idP, idR, idQ, idX, idS])
    expect(fallbackResult.updates.get(idQ)!.manualOrder).toBeGreaterThan(
      fallbackResult.updates.get(idX)!.manualOrder
    )
    expect(fallbackResult.updates.get(idX)!.manualOrder).toBeGreaterThan(
      fallbackResult.updates.get(idS)!.manualOrder
    )

    const sparseResult = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idQ] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idR, idS] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idS],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: new Map([
        [idP, 5000],
        [idQ, 2000],
        [idR, 1000],
        [idS, 500]
      ]),
      allWorktreeIds: [idP, idQ, idR, idS]
    })
    expect(sparseResult.updates.get(idS)?.manualOrder).toBe(1500)
  })

  it('prioritizes untouched non-dragged order when breaking cycles in fallback ranking', () => {
    const idA = 'local:wt-a#1'
    const idX = 'local:wt-x#1'
    const idB = 'local:wt-b#1'
    const pinnedDrag = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA, idB] },
        { key: repoSectionKey, worktreeIds: [idA, idX, idB] }
      ],
      sourceGroupKey: PINNED_GROUP_KEY,
      draggedIds: [idA],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: new Map(),
      allWorktreeIds: [idA, idX, idB]
    })
    expect(pinnedDrag.orderedIds).toEqual([idX, idB, idA])
    expect(pinnedDrag.updates.get(idX)!.manualOrder).toBeGreaterThan(
      pinnedDrag.updates.get(idB)!.manualOrder
    )
    expect(pinnedDrag.updates.get(idB)!.manualOrder).toBeGreaterThan(
      pinnedDrag.updates.get(idA)!.manualOrder
    )

    const middleStartDrag = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA, idB] },
        { key: repoSectionKey, worktreeIds: [idX, idA, idB] }
      ],
      sourceGroupKey: PINNED_GROUP_KEY,
      draggedIds: [idA],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: new Map(),
      allWorktreeIds: [idX, idA, idB]
    })
    expect(middleStartDrag.orderedIds).toEqual([idX, idB, idA])
    expect(middleStartDrag.updates.get(idX)!.manualOrder).toBeGreaterThan(
      middleStartDrag.updates.get(idB)!.manualOrder
    )
    expect(middleStartDrag.updates.get(idB)!.manualOrder).toBeGreaterThan(
      middleStartDrag.updates.get(idA)!.manualOrder
    )
  })

  it('keeps the source insertion when a foreign rank sits outside the source interval', () => {
    const idP = 'local:wt-p#1'
    const idQ = 'local:wt-q#1'
    const idR = 'local:wt-r#1'
    const idX = 'local:wt-x#1'
    const ranks = new Map([
      [idX, 4500],
      [idP, 3000],
      [idQ, 2000],
      [idR, 1000]
    ])
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idP, idQ] },
        { key: 'repo:other', worktreeIds: [idX] },
        { key: repoSectionKey, worktreeIds: [idP, idQ, idR] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idR],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: ranks,
      allWorktreeIds: [idX, idP, idQ, idR]
    })
    const next = new Map(ranks)
    for (const [id, update] of result.updates) {
      next.set(id, update.manualOrder)
    }
    expect(next.get(idP)!).toBeGreaterThan(next.get(idR)!)
    expect(next.get(idR)!).toBeGreaterThan(next.get(idQ)!)
  })

  it('keeps a cross-group selection from parking an unmoved row inside the moved ranks', () => {
    const idA = 'local:wt-a#1'
    const idB = 'local:wt-b#1'
    const idC = 'local:wt-c#1'
    const idX = 'local:wt-x#1'
    const idY = 'local:wt-y#1'
    const ranks = new Map([
      [idA, 6000],
      [idB, 5000],
      [idC, 4000],
      [idX, 3000],
      [idY, 0]
    ])
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA, idB, idC] },
        { key: 'repo:other', worktreeIds: [idX, idY] }
      ],
      sourceGroupKey: PINNED_GROUP_KEY,
      draggedIds: [idC, idX],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: ranks,
      allWorktreeIds: [idA, idB, idC, idX, idY]
    })
    const next = new Map(ranks)
    for (const [id, update] of result.updates) {
      next.set(id, update.manualOrder)
    }
    expect(next.get(idA)!).toBeGreaterThan(next.get(idC)!)
    expect(next.get(idC)!).toBeGreaterThan(next.get(idB)!)
  })

  it('places a repository drag after its pinned neighbor when an earlier group ranks higher', () => {
    const idA = 'local:wt-a#1'
    const idZ = 'local:wt-z#1'
    const idX = 'local:wt-x#1'
    const ranks = new Map([
      [idZ, 6000],
      [idX, 4000],
      [idA, 3000]
    ])
    const result = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA] },
        { key: 'repo:earlier', worktreeIds: [idZ] },
        { key: repoSectionKey, worktreeIds: [idX, idA] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idX],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: ranks,
      allWorktreeIds: [idZ, idX, idA]
    })
    const next = new Map(ranks)
    for (const [id, update] of result.updates) {
      next.set(id, update.manualOrder)
    }
    expect(next.get(idA)!).toBeGreaterThan(next.get(idX)!)
  })

  it('preserves filtered hidden row order during fallback and deduplicates cross-status pinned drops', () => {
    const idA = 'local:wt-a#1'
    const idZ = 'local:wt-z#1'
    const idH = 'local:wt-h#1'
    const idX = 'local:wt-x#1'
    const ranks = new Map([
      [idZ, 6000],
      [idH, 5000],
      [idX, 4000],
      [idA, 3000]
    ])
    const fallbackRes = buildManualOrderUpdatesForVisibleGroups({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA] },
        { key: 'repo:earlier', worktreeIds: [idZ] },
        { key: repoSectionKey, worktreeIds: [idX, idA] }
      ],
      sourceGroupKey: repoSectionKey,
      draggedIds: [idX],
      dropIndex: 2,
      now: 10000,
      rankByWorktreeId: ranks,
      allWorktreeIds: [idZ, idH, idX, idA]
    })
    expect(fallbackRes.updates.get(idZ)!.manualOrder).toBeGreaterThan(
      fallbackRes.updates.get(idH)!.manualOrder
    )
    expect(fallbackRes.updates.get(idA)!.manualOrder).toBeGreaterThan(
      fallbackRes.updates.get(idX)!.manualOrder
    )

    const dropRes = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA] },
        { key: 'status:todo', worktreeIds: [idA] },
        { key: 'status:in-progress', worktreeIds: [idX] }
      ],
      targetGroupKey: 'status:todo',
      draggedIds: [idX],
      dropIndex: 0,
      now: 10000,
      rankByWorktreeId: new Map([
        [idA, 9500],
        [idX, 1000]
      ]),
      allWorktreeIds: [idA, idX]
    })
    expect(dropRes.orderedIds).toEqual([idX, idA])
    expect(dropRes.updates.get(idX)!.manualOrder).toBeGreaterThan(
      dropRes.updates.get(idA)?.manualOrder ?? 9500
    )

    const hiddenCrossGroupDrop = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA] },
        { key: 'status:todo', worktreeIds: [idZ] },
        { key: 'status:doing', worktreeIds: [idA] },
        { key: 'status:done', worktreeIds: [idX] }
      ],
      targetGroupKey: 'status:todo',
      draggedIds: [idX],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: new Map([
        [idZ, 6000],
        [idH, 5000],
        [idA, 4000]
      ]),
      allWorktreeIds: [idZ, idH, idA, idX]
    })
    expect(hiddenCrossGroupDrop.updates.get(idH)!.manualOrder).toBeGreaterThan(
      hiddenCrossGroupDrop.updates.get(idA)!.manualOrder
    )
    expect(hiddenCrossGroupDrop.updates.get(idZ)!.manualOrder).toBeGreaterThan(
      hiddenCrossGroupDrop.updates.get(idX)!.manualOrder
    )
  })

  it('keeps the source lane order when a pinned duplicate appears first', () => {
    const idA = 'local:wt-a#1'
    const idB = 'local:wt-b#1'
    const idX = 'local:wt-x#1'
    const dropRes = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idB] },
        { key: 'status:todo', worktreeIds: [idA, idB] },
        { key: 'status:doing', worktreeIds: [idX] }
      ],
      targetGroupKey: 'status:doing',
      sourceGroupKey: 'status:todo',
      draggedIds: [idA, idB],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: new Map([
        [idA, 3000],
        [idB, 2000],
        [idX, 1000]
      ]),
      allWorktreeIds: [idA, idB, idX]
    })
    const next = new Map([
      [idA, 3000],
      [idB, 2000],
      [idX, 1000]
    ])
    for (const [id, update] of dropRes.updates) {
      next.set(id, update.manualOrder)
    }
    expect(next.get(idX)!).toBeGreaterThan(next.get(idA)!)
    expect(next.get(idA)!).toBeGreaterThan(next.get(idB)!)
  })

  it('keeps untouched pinned order when a status drop reindexes ranks', () => {
    const idH = 'local:wt-h#1'
    const idA = 'local:wt-a#1'
    const idX = 'local:wt-x#1'
    const ranks = new Map([
      [idH, 6000],
      [idA, 5000]
    ])
    const dropRes = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idH, idA] },
        { key: 'status:todo', worktreeIds: [idA] },
        { key: 'status:doing', worktreeIds: [idX] },
        { key: 'status:done', worktreeIds: [idH] }
      ],
      targetGroupKey: 'status:todo',
      sourceGroupKey: 'status:doing',
      draggedIds: [idX],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: ranks,
      allWorktreeIds: [idH, idA, idX]
    })
    const bounded = rankUpdatesForStatusDrop({
      orderedIds: dropRes.orderedIds,
      draggedIds: [idX],
      targetGroupIds: [idA],
      rankByWorktreeId: ranks,
      now: 10000,
      updates: dropRes.updates
    })
    expect(bounded.has(idH)).toBe(false)
    const next = new Map(ranks)
    for (const [id, update] of bounded) {
      next.set(id, update.manualOrder)
    }
    expect(next.get(idH)!).toBeGreaterThan(next.get(idA)!)
    expect(next.get(idA)!).toBeGreaterThan(next.get(idX)!)
  })

  it('keeps destination order when retained ranks conflict with the visible order', () => {
    const ranks = new Map([
      ['U', 1000],
      ['A', 5000],
      ['H', 6000],
      ['B', 4000]
    ])
    const dropRes = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: ['U', 'A', 'H', 'B'] },
        { key: 'status:todo', worktreeIds: ['A', 'B'] },
        { key: 'status:doing', worktreeIds: ['X'] },
        { key: 'status:done', worktreeIds: ['U', 'H'] }
      ],
      targetGroupKey: 'status:todo',
      sourceGroupKey: 'status:doing',
      draggedIds: ['X'],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: ranks,
      allWorktreeIds: ['U', 'A', 'H', 'B', 'X']
    })
    const bounded = rankUpdatesForStatusDrop({
      orderedIds: dropRes.orderedIds,
      draggedIds: ['X'],
      targetGroupIds: ['A', 'B'],
      rankByWorktreeId: ranks,
      now: 10000,
      updates: dropRes.updates
    })
    expect(bounded.has('U')).toBe(false)
    expect(bounded.has('H')).toBe(false)
    const next = new Map(ranks)
    for (const [id, update] of bounded) {
      next.set(id, update.manualOrder)
    }
    const rankOf = (id: string): number => next.get(id) ?? Number.NEGATIVE_INFINITY
    expect(rankOf('A')).toBeGreaterThan(rankOf('X'))
    expect(rankOf('X')).toBeGreaterThan(rankOf('B'))
    expect(rankOf('H')).toBeGreaterThan(rankOf('U'))
  })

  it('keeps untouched pinned order when retained cards only have fallback ranks', () => {
    const cardA = makeWorktree({
      id: 'wt-a',
      repoId: REPO.id,
      instanceId: 'wt-a#1',
      sortOrder: 5000
    })
    const cardB = makeWorktree({
      id: 'wt-b',
      repoId: REPO.id,
      instanceId: 'wt-b#1',
      sortOrder: 4000
    })
    const cardX = makeWorktree({
      id: 'wt-x',
      repoId: REPO.id,
      instanceId: 'wt-x#1',
      sortOrder: 0
    })
    const catalog = buildWorktreeManualOrderCatalog({
      worktrees: [cardA, cardB, cardX],
      folderWorkspaces: []
    })
    const idA = getWorktreeHostIdentity(cardA)
    const idB = getWorktreeHostIdentity(cardB)
    const idX = getWorktreeHostIdentity(cardX)
    expect(catalog.rankByKey.has(idA)).toBe(false)
    const dropRes = buildManualOrderUpdatesForGroupDrop({
      groups: [
        { key: PINNED_GROUP_KEY, worktreeIds: [idA, idB] },
        { key: 'status:todo', worktreeIds: [idB] },
        { key: 'status:doing', worktreeIds: [idX] },
        { key: 'status:done', worktreeIds: [idA] }
      ],
      targetGroupKey: 'status:todo',
      sourceGroupKey: 'status:doing',
      draggedIds: [idX],
      dropIndex: 1,
      now: 10000,
      rankByWorktreeId: catalog.rankByKey,
      allWorktreeIds: catalog.orderedKeys
    })
    const bounded = rankUpdatesForStatusDrop({
      orderedIds: dropRes.orderedIds,
      draggedIds: [idX],
      targetGroupIds: [idB],
      rankByWorktreeId: catalog.effectiveRankByKey,
      now: 10000,
      updates: dropRes.updates
    })
    expect(bounded.has(idA)).toBe(false)
    const next = new Map(catalog.effectiveRankByKey)
    for (const [id, update] of bounded) {
      next.set(id, update.manualOrder)
    }
    const rankOf = (id: string): number => next.get(id) ?? Number.NEGATIVE_INFINITY
    expect(rankOf(idA)).toBeGreaterThan(rankOf(idB))
    expect(rankOf(idB)).toBeGreaterThan(rankOf(idX))
  })
})
