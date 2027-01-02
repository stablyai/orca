import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { PINNED_GROUP_KEY as PIN } from '../../../../../../shared/sidebar-list/sections/group-keys'
import {
  buildManualOrderUpdatesForGroupDrop,
  buildManualOrderUpdatesForVisibleGroups,
  expandDraggedWorktreeIdsForVisibleLineage as expandLineage,
  type WorktreeDragGroup
} from './worktree-manual-order'
import { getReorderUnnestRows } from './worktree-lineage-drag-drop'
import { getWorktreeLineageDragRows } from './use-session'

const byRank = (
  ids: readonly string[],
  updates: ReadonlyMap<string, { manualOrder: number }>,
  base: ReadonlyMap<string, number> = new Map()
): string[] => {
  const rank = (id: string): number => updates.get(id)?.manualOrder ?? base.get(id)!
  return [...ids].sort((a, b) => rank(b) - rank(a))
}

const g = (key: string, worktreeIds: string[], nested?: string[]): WorktreeDragGroup =>
  nested ? { key, worktreeIds, nestedWorktreeIds: new Set(nested) } : { key, worktreeIds }

const idsOf = (gs: readonly WorktreeDragGroup[]) => [...new Set(gs.flatMap((x) => x.worktreeIds))]

const move = (
  groups: WorktreeDragGroup[],
  sourceGroupKey: string,
  draggedIds: string[],
  dropIndex: number,
  opts?: { all?: string[]; ranks?: ReadonlyMap<string, number> }
) =>
  buildManualOrderUpdatesForVisibleGroups({
    groups,
    sourceGroupKey,
    draggedIds,
    dropIndex,
    now: 100_000,
    rankByWorktreeId: opts?.ranks,
    allWorktreeIds: opts?.all ?? idsOf(groups)
  })

const drop = (
  groups: WorktreeDragGroup[],
  targetGroupKey: string,
  draggedIds: string[],
  dropIndex: number,
  all?: string[]
) =>
  buildManualOrderUpdatesForGroupDrop({
    groups,
    targetGroupKey,
    draggedIds,
    dropIndex,
    now: 100_000,
    allWorktreeIds: all ?? idsOf(groups)
  })

const item = (k: string, s: string, id: string, depth = 0, hostId: ExecutionHostId = 'local') => ({
  type: 'item' as const,
  rowKey: k,
  sectionKey: s,
  worktree: { id, hostId },
  depth
})

describe('pinned drag reorder with duplicated groups', () => {
  it('handles sparse middle/open-end overlap reorders and dense-gap reindex', () => {
    const all = ['u0', 'p1', 'u1', 'p2', 'u2', 'p3', 'u3']
    const groups = [g(PIN, ['p1', 'p2', 'p3']), g('repo:a', all)]
    const ranks = new Map(all.map((id, i): [string, number] => [id, (all.length - i) * 1000]))

    const mid = move(groups, PIN, ['p3'], 1, { all, ranks })
    expect([...mid.updates.keys()]).toEqual(['p3'])
    expect(mid.updates.get('p3')?.manualOrder).toBe(5000)

    const top = move(groups, PIN, ['p3'], 0, { all, ranks })
    expect(top.updates.get('p3')?.manualOrder).toBe(6500)
    expect(byRank(all, top.updates, ranks)).toEqual(['u0', 'p3', 'p1', 'u1', 'p2', 'u2', 'u3'])

    const bot = move(groups, PIN, ['p1'], 3, { all, ranks })
    expect(bot.updates.get('p1')?.manualOrder).toBe(1500)

    const dense = new Map(ranks).set('u0', 6001)
    const reindexed = move(groups, PIN, ['p3'], 0, { all, ranks: dense })
    expect(reindexed.updates.size).toBe(7)
    expect(byRank(all, reindexed.updates)).toEqual(['u0', 'p3', 'p1', 'u1', 'p2', 'u2', 'u3'])
  })

  it('reindexes non-Manual transitions without stale-follower teleportation', () => {
    const all = ['u0', 'p1', 'u1', 'p2', 'u2', 'p3', 'u3']
    const res = move([g(PIN, ['p1', 'p2', 'p3']), g('r', all)], PIN, ['p3'], 0, {
      all: all.toReversed()
    })
    expect(byRank(['p1', 'p2', 'p3'], res.updates)).toEqual(['p3', 'p1', 'p2'])
    expect(byRank(all, res.updates)).toEqual(['u0', 'p3', 'p1', 'u1', 'p2', 'u2', 'u3'])

    const lanes = [g(PIN, ['p1', 'p2']), g('t', ['t0', 'p1', 't1']), g('d', ['d0', 'p2', 'd1'])]
    const status = drop(lanes, 'd', ['p1'], 2, ['d1', 'p2', 'd0', 't1', 'p1', 't0'])
    expect(byRank(['d0', 'p2', 'p1', 'd1'], status.updates)).toEqual(['d0', 'p2', 'p1', 'd1'])
    expect(byRank(['t0', 't1'], status.updates)).toEqual(['t0', 't1'])
  })

  it('avoids false cycles on nested pinned children and resets moved-root runs', () => {
    const nested = move([g(PIN, ['w', 'c', 'x']), g('r', ['p', 'c', 'w'], ['c'])], PIN, ['x'], 0)
    expect(byRank(['w', 'c', 'x'], nested.updates)).toEqual(['x', 'w', 'c'])
    expect(byRank(['p', 'w'], nested.updates)).toEqual(['p', 'w'])

    const rootGroups = [g(PIN, ['a', 'a1', 'p', 'd'], ['a1', 'd']), g('r2', ['d', 'a1'])]
    const moved = move(rootGroups, PIN, ['p'], 0)
    expect(byRank(['d', 'a1'], moved.updates)).toEqual(['d', 'a1'])
    expect(byRank(['p', 'a'], moved.updates)).toEqual(['p', 'a'])
  })

  it('splices by stratum for nested reorders and root drops below subtrees', () => {
    const nested = [g(PIN, ['w0', 'c1', 'c2']), g('r', ['p1', 'c1', 'c2', 'p2'], ['c1', 'c2'])]
    const down = move(nested, 'r', ['c1'], 3)
    expect(byRank(['w0', 'c1', 'c2'], down.updates)).toEqual(['w0', 'c2', 'c1'])
    expect(byRank(['p1', 'p2'], down.updates)).toEqual(['p1', 'p2'])

    const roots = [g(PIN, ['c2', 'p1', 'p2']), g('r', ['p1', 'p2', 'c2'], ['c2'])]
    const bottom = move(roots, 'r', ['p1'], 3)
    expect(byRank(['p1', 'p2'], bottom.updates)).toEqual(['p2', 'p1'])
    expect(byRank(['c2', 'p1', 'p2'], bottom.updates)).toEqual(['c2', 'p2', 'p1'])
  })

  it('preserves Pinned order on group drops and skips no-op status drops', () => {
    const lanes = [
      g(PIN, ['p1', 'p2', 'p3']),
      g('t', ['p2', 't1']),
      g('d', ['d1', 'p1', 'p3', 'd2'])
    ]
    const moved = drop(lanes, 'd', ['t1'], 2)
    expect(byRank(['p1', 'p2', 'p3'], moved.updates)).toEqual(['p1', 'p2', 'p3'])
    const done = ['d1', 'p1', 't1', 'p3', 'd2']
    expect(byRank(done, moved.updates)).toEqual(done)

    const noop = drop([g(PIN, ['p1', 'p2']), g('d', ['p1', 'd1'])], 'd', ['p1'], 0)
    expect(noop.changed).toBe(false)
    expect(noop.updates.size).toBe(0)
  })

  it('never unnests flat depth-0 pinned copies during reorder', () => {
    const flat = { id: 'c1', hostId: 'local' as const }
    const nested = { id: 'c2', hostId: 'local' as const }
    const base = {
      folderParentOf: () => undefined,
      workspaceParentOf: () => 'local|p1',
      keepsParent: () => false
    }
    expect(getReorderUnnestRows({ ...base, pickedCopies: [flat] })).toEqual([])
    const unnested = getReorderUnnestRows({
      ...base,
      pickedCopies: [flat, nested],
      nestedWorktreeIds: new Set(['local|c2'])
    })
    expect(unnested).toEqual([nested])
  })

  it('scopes lineage drag rows by host group and blocks folder-row swallows', () => {
    const rows = [
      item('h1:pin:p', PIN, 'p', 0, 'ssh:h1'),
      item('h1:pin:c', PIN, 'c', 1, 'ssh:h1'),
      item('h1:r:p', 'r', 'p', 0, 'ssh:h1'),
      item('h1:r:c', 'r', 'c', 1, 'ssh:h1'),
      item('h1:r:o', 'r', 'o', 0, 'ssh:h1'),
      item('h1:r:oc', 'r', 'oc', 1, 'ssh:h1'),
      { type: 'folder-workspace' as const, key: 'folder-workspace:ssh:h1|folder:f1' },
      item('h1:f:fc1', 'folder-lane:g1', 'fc1', 1, 'ssh:h1'),
      item('h2:pin:p', PIN, 'p', 0, 'ssh:h2'),
      item('h2:r:p', 'r', 'p', 0, 'ssh:h2'),
      item('h2:r:c2', 'r', 'c2', 1, 'ssh:h2')
    ]
    const groupKeyByRowKey = new Map<string, string>()
    for (const entry of rows) {
      if (entry.type === 'item') {
        groupKeyByRowKey.set(entry.rowKey, `host:${entry.worktree.hostId}|${entry.sectionKey}`)
      }
    }
    const scoped = getWorktreeLineageDragRows({
      rows,
      groupKeyByRowKey,
      sourceGroupKey: 'host:ssh:h1|pinned',
      byHostIdentity: true
    })
    const dragged = ['ssh:h1|p', 'ssh:h1|o', 'ssh:h1|folder:f1', 'ssh:h2|p']
    const expected = 'ssh:h1|p,ssh:h1|c,ssh:h1|o,ssh:h1|oc,ssh:h2|p,ssh:h2|c2,ssh:h1|folder:f1'
    expect(expandLineage(scoped, dragged)).toEqual(expected.split(','))
    const unscoped = getWorktreeLineageDragRows({ rows, groupKeyByRowKey })
    expect(expandLineage(unscoped, ['o'])).toEqual(['o', 'oc'])
  })
})
