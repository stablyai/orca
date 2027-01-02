import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildLineageRowProjection } from './lineage-row-projection'
import type { WorktreeItemRow } from './renderable-rows'

function row(name: string, sectionKey: string, depth: number, groupDepth: number): WorktreeItemRow {
  return {
    type: 'item',
    rowKey: name,
    sectionKey,
    worktree: makeWorktree({ id: name, repoId: 'repo' }),
    repo: undefined,
    depth,
    groupDepth,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

it('starts Minimal titles at the project name and moves their children along', () => {
  const rows = [
    row('top', 'repo:a', 0, 0),
    row('top-child', 'repo:a', 1, 0),
    row('grouped', 'repo:b', 0, 1),
    row('grouped-child', 'repo:b', 1, 1),
    row('pinned', 'pinned', 0, 0),
    row('pinned-child', 'pinned', 1, 0)
  ]
  const { frames } = buildLineageRowProjection(rows, 'repo', true, true, { v2: true })

  // A Minimal title starts 1px past left + contentIndent; the project name is at 32, or 42 in a group.
  expect(frames.map(({ left, contentIndent }) => [left, contentIndent])).toEqual([
    [0, 31],
    [42, 0],
    [10, 31],
    [52, 0],
    [0, 13],
    [25, 0]
  ])
  expect(frames.map(({ guides }) => guides?.branch?.x)).toEqual([
    undefined,
    34,
    undefined,
    44,
    undefined,
    17
  ])
})
