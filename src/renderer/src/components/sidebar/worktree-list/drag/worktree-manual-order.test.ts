import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { PINNED_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import {
  buildManualOrderUpdatesForGroupDrop,
  buildManualOrderUpdatesForVisibleGroups,
  expandDraggedWorktreeIdsForVisibleLineage,
  type WorktreeDragGroup
} from './worktree-manual-order'
import { getWorktreeLineageDragRows } from './use-session'

type Group = WorktreeDragGroup
type RankMap = ReadonlyMap<string, number>
type OrderResult = { updates: ReadonlyMap<string, { manualOrder: number }> }
type Opts = { all?: readonly string[]; ranks?: RankMap; retained?: ReadonlySet<string> }

const byRank = (ids: readonly string[], res: OrderResult, base: RankMap = new Map()): string[] => {
  const rank = (id: string): number => res.updates.get(id)?.manualOrder ?? base.get(id)!
  return [...ids].sort((a, b) => rank(b) - rank(a))
}
const group = (key: string, worktreeIds: string[], parents?: Record<string, string>): Group =>
  parents
    ? { key, worktreeIds, parentByWorktreeId: new Map(Object.entries(parents)) }
    : { key, worktreeIds }
const pinned = (ids: string[], parents?: Record<string, string>) =>
  group(PINNED_GROUP_KEY, ids, parents)
const allIds = (gs: readonly Group[]) => [...new Set(gs.flatMap((g) => g.worktreeIds))]
const rankMap = (ids: readonly string[]) =>
  new Map(ids.map((id, i): [string, number] => [id, (ids.length - i) * 1000]))

const reorder = (groups: Group[], src: string, ids: string[], at: number, opts: Opts = {}) =>
  buildManualOrderUpdatesForVisibleGroups({
    groups,
    sourceGroupKey: src,
    draggedIds: ids,
    dropIndex: at,
    now: 100_000,
    rankByWorktreeId: opts.ranks,
    allWorktreeIds: opts.all ?? allIds(groups),
    retainedParentIdentities: opts.retained
  })

const dropIn = (groups: Group[], dst: string, ids: string[], at: number, all?: string[]) =>
  buildManualOrderUpdatesForGroupDrop({
    groups,
    targetGroupKey: dst,
    draggedIds: ids,
    dropIndex: at,
    now: 100_000,
    allWorktreeIds: all ?? allIds(groups)
  })

describe('pinned drag reorder with duplicated groups', () => {
  it('avoids midpoint rank collisions, bounds open ends, and reindexes dense gaps', () => {
    const all = ['u0', 'p1', 'u1', 'p2', 'u2', 'p3', 'u3']
    const groups = [pinned(['p1', 'p2', 'p3']), group('repo:a', all)]
    const ranks = rankMap(all)
    const mid = reorder(groups, PINNED_GROUP_KEY, ['p3'], 1, { all, ranks })
    expect([...mid.updates.keys()]).toEqual(['p3'])
    expect(mid.updates.get('p3')?.manualOrder).not.toBe(ranks.get('u1'))
    expect(byRank(['p1', 'p2', 'p3'], mid, ranks)).toEqual(['p1', 'p3', 'p2'])
    const rest = all.filter((id) => id !== 'p3')
    expect(byRank(rest, mid, ranks)).toEqual(rest)

    const top = reorder(groups, PINNED_GROUP_KEY, ['p3'], 0, { all, ranks })
    expect(byRank(all, top, ranks)).toEqual(['u0', 'p3', 'p1', 'u1', 'p2', 'u2', 'u3'])
    const bottom = reorder(groups, PINNED_GROUP_KEY, ['p1'], 3, { all, ranks })
    expect(byRank(all, bottom, ranks)).toEqual(['u0', 'u1', 'p2', 'u2', 'p3', 'p1', 'u3'])
    const denseRanks = new Map(ranks).set('u0', 6001)
    const dense = reorder(groups, PINNED_GROUP_KEY, ['p3'], 0, { all, ranks: denseRanks })
    expect(dense.updates.size).toBe(7)
    expect(byRank(all, dense)).toEqual(['u0', 'p3', 'p1', 'u1', 'p2', 'u2', 'u3'])
  })

  it('reindexes non-Manual transitions without stale-follower teleportation or repo flips', () => {
    const all = ['u0', 'p1', 'u1', 'p2', 'u2', 'p3', 'u3']
    const groups = [pinned(['p1', 'p2', 'p3']), group('repo:a', all)]
    const res = reorder(groups, PINNED_GROUP_KEY, ['p3'], 0, { all: all.toReversed() })
    expect(byRank(['p1', 'p2', 'p3'], res)).toEqual(['p3', 'p1', 'p2'])
    expect(byRank(all, res)).toEqual(['u0', 'p3', 'p1', 'u1', 'p2', 'u2', 'u3'])

    const cross = [pinned(['p1', 'b2', 'b1']), group('a', ['a0', 'p1']), group('b', ['b1', 'b2'])]
    const repoDrag = reorder(cross, 'a', ['a0'], 2)
    expect(byRank(['p1', 'a0'], repoDrag)).toEqual(['p1', 'a0'])
    expect(byRank(['b1', 'b2'], repoDrag)).toEqual(['b1', 'b2'])

    const lanes = [pinned(['p1', 'p2']), group('t', ['t0', 'p1', 't1']), group('d', ['d0', 'p2'])]
    const status = dropIn(lanes, 'd', ['p1'], 2, ['p2', 'd0', 't1', 'p1', 't0'])
    expect(byRank(['d0', 'p2', 'p1'], status)).toEqual(['d0', 'p2', 'p1'])
    expect(byRank(['t0', 't1'], status)).toEqual(['t0', 't1'])
  })

  it('separates siblings by parent across grandchildren, moved roots, and folders', () => {
    const deepP = { c1: 'p', gc1: 'c1', c2: 'p' }
    const deepG = [pinned(['c2', 'gc1', 'x']), group('r', ['p', 'c1', 'gc1', 'c2'], deepP)]
    const deep = reorder(deepG, PINNED_GROUP_KEY, ['x'], 0)
    expect(byRank(['c2', 'gc1', 'x'], deep)).toEqual(['x', 'c2', 'gc1'])
    expect(byRank(['c1', 'c2'], deep)).toEqual(['c1', 'c2'])

    const p = { c1: 'f1', c2: 'f1', d1: 'f2' }
    const fl = [pinned(['d1', 'c1', 'c2', 'x']), group('folder-lane:1', ['c1', 'c2', 'd1'], p)]
    const flRes = reorder(fl, PINNED_GROUP_KEY, ['x'], 0)
    expect(byRank(['d1', 'c1', 'c2', 'x'], flRes)).toEqual(['x', 'd1', 'c1', 'c2'])

    const mv = [pinned(['a', 'a1', 'p', 'd'], { a1: 'a', d: 'p' }), group('r2', ['d', 'a1'])]
    const mvRes = reorder(mv, PINNED_GROUP_KEY, ['p'], 0)
    expect(byRank(['d', 'a1'], mvRes)).toEqual(['d', 'a1'])
    expect(byRank(['p', 'a'], mvRes)).toEqual(['p', 'a'])
  })

  it('handles depth-2 siblings, unnesting, root bottom drops, and unpinned-parent drags', () => {
    const p = { c1: 'p1', c2: 'p1', gc2: 'c2', c3: 'p2' }
    const repo = group('r', ['p1', 'c1', 'c2', 'gc2', 'p2', 'c3'], p)
    const tree = [pinned(['w0', 'c1', 'c2', 'gc2']), repo]
    const sib = reorder(tree, 'r', ['c1'], 4, { retained: new Set(['p1']) })
    expect(byRank(['c1', 'c2'], sib)).toEqual(['c2', 'c1'])
    expect(byRank(['p1', 'p2'], sib)).toEqual(['p1', 'p2'])
    const bound = reorder(tree, 'r', ['c1'], 4, { retained: new Set() })
    expect(byRank(['p1', 'c1', 'p2'], bound)).toEqual(['p1', 'c1', 'p2'])
    expect(byRank(['p1', 'p2', 'c1'], reorder(tree, 'r', ['c1'], 6))).toEqual(['p1', 'p2', 'c1'])

    const roots = [pinned(['c2', 'p1', 'p2']), group('r', ['p1', 'p2', 'c2'], { c2: 'p2' })]
    expect(byRank(['c2', 'p1', 'p2'], reorder(roots, 'r', ['p1'], 3))).toEqual(['c2', 'p2', 'p1'])

    const all = ['w0', 'c1', 'w1', 'p1', 'p2']
    const unpinned = [pinned(['w0', 'c1', 'w1']), group('r', ['p1', 'c1', 'p2'], { c1: 'p1' })]
    const ranks = rankMap(all)
    const sparse = reorder(unpinned, 'r', ['p1', 'c1'], 3, { all, ranks })
    expect([...sparse.updates.keys()]).toEqual(['p1'])
    expect(byRank(['p1', 'p2'], sparse, ranks)).toEqual(['p2', 'p1'])
    expect(byRank(['w0', 'c1', 'w1'], sparse, ranks)).toEqual(['w0', 'c1', 'w1'])
    const fallback = reorder(unpinned, 'r', ['p1', 'c1'], 3, { all })
    expect(byRank(['p1', 'p2'], fallback)).toEqual(['p2', 'p1'])
    expect(byRank(['w0', 'c1', 'w1'], fallback)).toEqual(['w0', 'c1', 'w1'])
  })

  it('preserves Pinned order on group drops and skips no-op status drops', () => {
    const lanes = [pinned(['p1', 'p2', 'p3']), group('t', ['p2', 't1']), group('d', ['p1', 'p3'])]
    const moved = dropIn(lanes, 'd', ['t1'], 1)
    expect(byRank(['p1', 'p2', 'p3'], moved)).toEqual(['p1', 'p2', 'p3'])
    expect(byRank(['p1', 't1', 'p3'], moved)).toEqual(['p1', 't1', 'p3'])
    const noop = dropIn([pinned(['p1', 'p2']), group('d', ['p1', 'd1'])], 'd', ['p1'], 0)
    expect(noop.changed).toBe(false)
    expect(noop.updates.size).toBe(0)
  })

  it('inserts depth-0 barriers across hosts, folders, and skipped roots', () => {
    const groupKeyByRowKey = new Map<string, string>()
    type InputRow = Parameters<typeof getWorktreeLineageDragRows>[0]['rows'][number]
    const item = (hostId: ExecutionHostId, sectionKey: string, id: string, depth = 0): InputRow => {
      const rowKey = `${hostId}:${sectionKey}:${id}`
      groupKeyByRowKey.set(rowKey, `host:${hostId}|${sectionKey}`)
      return { type: 'item', rowKey, sectionKey, worktree: { id, hostId }, depth }
    }
    const rows: InputRow[] = [
      { type: 'host-header' },
      item('ssh:h1', PINNED_GROUP_KEY, 'p'),
      item('ssh:h1', PINNED_GROUP_KEY, 'c', 1),
      { type: 'header' },
      item('ssh:h1', 'r', 'u'),
      item('ssh:h1', 'r', 'p'),
      item('ssh:h1', 'r', 'c_unpinned', 1),
      { type: 'folder-workspace' },
      item('ssh:h1', 'folder-lane:g', 'fc1', 1),
      { type: 'host-header' },
      item('ssh:h2', PINNED_GROUP_KEY, 'p'),
      item('ssh:h2', PINNED_GROUP_KEY, 'orphan', 1),
      item('ssh:h2', 'r', 'p'),
      item('ssh:h2', 'r', 'c2', 1)
    ]
    const scoped = getWorktreeLineageDragRows({
      rows,
      groupKeyByRowKey,
      sourceGroupKey: 'host:ssh:h1|pinned',
      byHostIdentity: true
    })
    const expand = expandDraggedWorktreeIdsForVisibleLineage
    expect(expand(scoped, ['ssh:h1|u'])).toEqual(['ssh:h1|u'])
    const both = expand(scoped, ['ssh:h1|p', 'ssh:h2|p'])
    expect(both).toEqual(['ssh:h1|p', 'ssh:h1|c', 'ssh:h2|p', 'ssh:h2|c2'])
    expect(expand(getWorktreeLineageDragRows({ rows, groupKeyByRowKey }), ['u'])).toEqual(['u'])
  })
})
