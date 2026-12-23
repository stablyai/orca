import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { HOST_SECTION_INSET } from '../rows/indentation'
import { buildHostSectionLayout } from './host-section-layout'
import { buildLineageRowProjection, type LineageRail } from './lineage-row-projection'
import { lineageItemRow as item } from './lineage-row-projection.test-fixture'
import type { RenderRow } from './render-row'

function hostHeader(hostId: ExecutionHostId, collapsed = false): RenderRow {
  return {
    type: 'host-header',
    key: `host:${hostId}`,
    hostId,
    kind: hostId === 'local' ? 'local' : 'ssh',
    label: hostId,
    detail: '',
    health: 'available',
    collapsed,
    count: 1
  }
}

function sectionHeader(key: string, projectGroupDepth = 0): RenderRow {
  return {
    type: 'header',
    key,
    label: key,
    count: 1,
    projectGroupDepth,
    icon: { kind: 'project' }
  }
}

function railXs(rail: LineageRail | null | undefined): number[] {
  const xs: number[] = []
  for (let node = rail; node; node = node.next) {
    xs.push(node.x)
  }
  return xs
}

describe('buildHostSectionLayout', () => {
  it('returns zero insets and no sections when no host headers exist', () => {
    const rows: RenderRow[] = [sectionHeader('repo-a'), item('root', 0), item('child', 1)]
    const layout = buildHostSectionLayout(rows)

    expect(layout.hasHostSections).toBe(false)
    expect(layout.firstHostHeaderIndex).toBe(-1)
    expect(layout.sections).toEqual([])
    expect(rows.map((_, i) => layout.getRowHostInset(i))).toEqual([0, 0, 0])
  })

  it('keeps global rows, host headers, and collapsed hosts unindented while spanning expanded hosts', () => {
    const rows: RenderRow[] = [
      sectionHeader('pinned'),
      item('global-item', 0),
      hostHeader('local', false),
      sectionHeader('repo-local'),
      item('local-root', 0),
      hostHeader('ssh:collapsed', true),
      hostHeader('ssh:remote', false),
      sectionHeader('repo-remote'),
      item('remote-root', 0)
    ]
    const layout = buildHostSectionLayout(rows)

    expect(layout.hasHostSections).toBe(true)
    expect(layout.firstHostHeaderIndex).toBe(2)
    expect(rows.map((_, i) => layout.getRowHostInset(i))).toEqual([
      0,
      0,
      0,
      HOST_SECTION_INSET,
      HOST_SECTION_INSET,
      0,
      0,
      HOST_SECTION_INSET,
      HOST_SECTION_INSET
    ])
    expect(layout.sections).toEqual([
      { hostId: 'local', headerIndex: 2, endIndex: 4 },
      { hostId: 'ssh:remote', headerIndex: 6, endIndex: 8 }
    ])
  })
})

describe('buildLineageRowProjection host section geometry', () => {
  it('translates workspace frames and lineage guides by HOST_SECTION_INSET while preserving contentIndent', () => {
    const baseRows: RenderRow[] = [
      sectionHeader('repo-a'),
      item('root', 0),
      item('mid', 1),
      item('leaf', 2),
      item('sib', 1)
    ]
    const hostedRows: RenderRow[] = [
      sectionHeader('global'),
      item('global-root', 0),
      hostHeader('local'),
      ...baseRows
    ]

    for (const variant of [
      { newCardStyle: false, statusLane: false, v2: false },
      { newCardStyle: true, statusLane: true, v2: false },
      { newCardStyle: true, statusLane: false, v2: true }
    ]) {
      const base = buildLineageRowProjection(
        baseRows,
        'repo',
        variant.newCardStyle,
        variant.statusLane,
        { v2: variant.v2 }
      )
      const hosted = buildLineageRowProjection(
        hostedRows,
        'repo',
        variant.newCardStyle,
        variant.statusLane,
        { v2: variant.v2 }
      )

      // Global row above first host keeps exact unhosted geometry.
      expect(hosted.frames[1].left).toBe(base.frames[1].left)
      expect(hosted.frames[1].contentIndent).toBe(base.frames[1].contentIndent)

      // Hosted rows shift left and all guide x-coordinates by exact +HOST_SECTION_INSET.
      for (let i = 1; i < baseRows.length; i += 1) {
        const bf = base.frames[i]
        const hf = hosted.frames[i + 3]
        expect(hf.left).toBe(bf.left + HOST_SECTION_INSET)
        expect(hf.contentIndent).toBe(bf.contentIndent)
        expect(hf.right).toBe(bf.right)

        if (bf.guides?.branch) {
          expect(hf.guides?.branch).toEqual({
            ...bf.guides.branch,
            x: bf.guides.branch.x + HOST_SECTION_INSET,
            to: bf.guides.branch.to + HOST_SECTION_INSET
          })
        }
        if (bf.guides?.stem !== null && bf.guides?.stem !== undefined) {
          expect(hf.guides?.stem).toBe(bf.guides.stem + HOST_SECTION_INSET)
        }
        expect(railXs(hf.guides?.rails)).toEqual(
          railXs(bf.guides?.rails).map((x) => x + HOST_SECTION_INSET)
        )
      }
    }
  })

  it('closes any open lineage family at a host boundary', () => {
    const rows: RenderRow[] = [
      hostHeader('local'),
      item('local-root', 0),
      item('local-child', 1),
      hostHeader('ssh:remote'),
      item('remote-root', 0)
    ]
    const { frames } = buildLineageRowProjection(rows, 'repo', true)

    expect(frames[1].end).toBe(2)
    expect(frames[4].parent).toBeNull()
    expect(frames[4].root).toBe(4)
  })
})
