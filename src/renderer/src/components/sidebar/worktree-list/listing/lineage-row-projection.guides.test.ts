import { describe, expect, it } from 'vitest'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { RenderRow } from './render-row'
import { buildLineageRowProjection, type LineageRail } from './lineage-row-projection'
import { lineageItemRow as item } from './lineage-row-projection.test-fixture'

function railXs(rail: LineageRail | null | undefined): number[] {
  const xs: number[] = []
  for (let node = rail; node; node = node.next) {
    xs.push(node.x)
  }
  return xs
}

describe('lineage row guides', () => {
  // root
  // ├ mid
  // │ ├ a
  // │ │ └ a1
  // │ └ b
  // └ sib
  // solo
  const rows = [
    item('root', 0),
    item('mid', 1),
    item('a', 2),
    item('a1', 3),
    item('b', 2),
    item('sib', 1),
    item('solo', 0)
  ]
  const { frames } = buildLineageRowProjection(rows, 'none', true)
  const guides = frames.map((frame) => frame.guides)
  const x = (index: number) => frames[index].left - 8

  it('leaves standalone rows without connectors', () => {
    expect(guides[6]).toBeNull()
  })

  it('drops a stem from each expanded parent toward its children', () => {
    expect(guides[0]).toEqual({ rails: null, branch: null, stem: x(1) })
    expect(guides[1]?.stem).toBe(x(2))
    expect(guides[2]?.stem).toBe(x(3))
    expect(guides[4]?.stem).toBeNull()
  })

  it('tees into children with later siblings and elbows into the last child', () => {
    expect(guides[1]?.branch).toMatchObject({ x: x(1), last: false })
    expect(guides[2]?.branch).toMatchObject({ x: x(2), last: false })
    expect(guides[4]?.branch).toMatchObject({ x: x(4), last: true })
    expect(guides[5]?.branch).toMatchObject({ x: x(5), last: true })
  })

  it('ends each elbow at the child card border', () => {
    expect(guides[1]?.branch?.to).toBe(frames[1].left + 5)
  })

  it('carries ancestor lines through rows nested under a non-last branch', () => {
    // a1 sits under a (has sibling b) under mid (has sibling sib).
    expect(railXs(guides[3]?.rails)).toEqual([x(2), x(1)])
    // b is mid's last child, but mid still has sibling sib below.
    expect(railXs(guides[4]?.rails)).toEqual([x(1)])
    expect(guides[5]?.rails).toBeNull()
  })

  it('aligns legacy guides with the narrower status dot', () => {
    const legacy = buildLineageRowProjection(rows, 'none', false).frames
    expect(legacy[1].guides?.branch?.x).toBe(legacy[1].left - 10)
  })

  it('keeps a deep single-child chain free of rails', () => {
    const chain = Array.from({ length: 1_000 }, (_, depth) => item(`c${depth}`, depth))
    const chainFrames = buildLineageRowProjection(chain, 'none', true).frames
    expect(chainFrames.every((frame) => frame.guides?.rails === null)).toBe(true)
    expect(chainFrames.slice(1).every((frame) => frame.guides?.branch?.last)).toBe(true)
  })

  it('carries one rail per open ancestor on a deep branching tree', () => {
    const depth = 500
    const comb = [
      ...Array.from({ length: depth }, (_, d) => item(`c${d}`, d)),
      ...Array.from({ length: depth - 1 }, (_, i) => item(`l${depth - 1 - i}`, depth - 1 - i))
    ]
    const combFrames = buildLineageRowProjection(comb, 'none', true).frames
    expect(railXs(combFrames[depth - 1].guides?.rails)).toHaveLength(depth - 2)
  })
})

describe('project tree card alignment', () => {
  const repoItem = (
    id: string,
    groupDepth: number,
    depth = 0,
    sectionKey = 'repo-1'
  ): RenderRow => {
    const base = item(id, depth)
    if (base.type !== 'item') {
      throw new Error('expected item row')
    }
    return { ...base, groupDepth, sectionKey }
  }

  const folderItem = (id: string, groupDepth: number): RenderRow => ({
    type: 'folder-workspace',
    key: `folder:${id}`,
    folderWorkspace: {
      id,
      projectGroupId: 'grp-1',
      folderPath: `/work/${id}`,
      name: id,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    },
    projectGroup: {
      id: 'grp-1',
      name: 'Work',
      parentPath: '/work',
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    },
    depth: 0,
    groupDepth,
    lineageChildCount: 0
  })

  it('nests project cards one tree step right of their header and keeps Pinned flush', () => {
    const projectRows = [
      repoItem('pinned', 0, 0, PINNED_GROUP_KEY),
      repoItem('root-project-card', 0),
      repoItem('grouped-project-card', 1),
      folderItem('folder-card', 1),
      repoItem('max-depth-card', 6)
    ]
    const { frames } = buildLineageRowProjection(projectRows, 'repo', true)
    expect(frames.map((frame) => frame.left)).toEqual([0, 18, 36, 18, 126])
    expect(frames.map((frame) => frame.contentIndent)).toEqual([13, 13, 13, 13, 13])
  })

  it('keeps lineage children and their guides cleanly inside the project indent guide', () => {
    const nested = [repoItem('parent', 0, 0), repoItem('child', 0, 1)]
    const { frames } = buildLineageRowProjection(nested, 'repo', true, false, { v2: true })
    expect(frames[0].left).toBe(18)
    expect(frames[1].left).toBe(43)
    expect(frames[1].guides?.branch).toEqual({ x: 35, to: 48, last: true })
  })
})
