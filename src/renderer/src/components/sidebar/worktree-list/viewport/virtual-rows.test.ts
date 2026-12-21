import { describe, expect, it } from 'vitest'
import type { VirtualItem } from '@tanstack/react-virtual'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RenderRow } from '../listing/render-row'
import {
  estimateRenderRowSize,
  getActiveStickyIndexesForScroll,
  getStickyHeaderIndexes,
  getStickyHeaderRowProps
} from './virtual-rows'
import { getProjectGroupHeaderSectionEndByGroupId } from './worktree-header-section-boundaries'

function hostRow(hostId: ExecutionHostId): RenderRow {
  return {
    type: 'host-header',
    key: `host:${hostId}`,
    hostId,
    kind: hostId === 'local' ? 'local' : 'ssh',
    label: hostId,
    detail: '',
    health: 'available',
    collapsed: false,
    count: 1
  }
}

function groupRow(key: string): RenderRow {
  return { type: 'header', key, label: key, count: 1, icon: { kind: 'project' } }
}

function virtualItem(index: number, start: number, size: number): VirtualItem {
  return { key: index, index, start, end: start + size, size, lane: 0 }
}

describe('getActiveStickyIndexesForScroll', () => {
  // Host A [0], group under A [1], host B [2] at 600.
  const rows = [hostRow('ssh:build'), groupRow('repo'), hostRow('local')]
  const virtualItems = [virtualItem(0, 0, 42), virtualItem(1, 46, 34), virtualItem(2, 600, 46)]

  it('pushes the pinned host and its group out as the next host reaches them', () => {
    const active = getActiveStickyIndexesForScroll({
      rows,
      rangeStartIndex: 1,
      scrollOffset: 590,
      stickyHeaderIndexes: getStickyHeaderIndexes(rows),
      virtualItems
    })

    expect(active).toEqual({
      hostIndex: 0,
      groupIndex: 1,
      hostPush: { start: 564, end: 600 },
      groupPush: { start: 536, end: 600 }
    })
  })

  it('pushes a global group above the first host out as that host arrives', () => {
    const globalRows = [groupRow('empty'), hostRow('ssh:build')]
    expect(
      getActiveStickyIndexesForScroll({
        rows: globalRows,
        rangeStartIndex: 0,
        scrollOffset: 290,
        stickyHeaderIndexes: getStickyHeaderIndexes(globalRows),
        virtualItems: [virtualItem(0, 0, 34), virtualItem(1, 300, 46)]
      })
    ).toEqual({
      hostIndex: null,
      groupIndex: 0,
      hostPush: null,
      groupPush: { start: 272, end: 300 }
    })
  })

  it('pushes only for an incoming host, not an incoming group or an unmounted host', () => {
    // Host A [0], groups [1] and [2] under A, host B [3] at 600.
    const hostGroupRows = [hostRow('ssh:build'), groupRow('a'), groupRow('b'), hostRow('local')]
    const items = [
      virtualItem(0, 0, 42),
      virtualItem(1, 46, 34),
      virtualItem(2, 300, 34),
      virtualItem(3, 600, 46)
    ]
    const resolve = (scrollOffset: number, mounted: VirtualItem[]) =>
      getActiveStickyIndexesForScroll({
        rows: hostGroupRows,
        rangeStartIndex: 1,
        scrollOffset,
        stickyHeaderIndexes: getStickyHeaderIndexes(hostGroupRows),
        virtualItems: mounted
      })

    expect(resolve(250, items)).toMatchObject({ groupIndex: 1, groupPush: null })
    expect(resolve(590, items.slice(0, 3)).hostPush).toBeNull()

    const groupRows = [groupRow('a'), groupRow('b')]
    expect(
      getActiveStickyIndexesForScroll({
        rows: groupRows,
        rangeStartIndex: 0,
        scrollOffset: 290,
        stickyHeaderIndexes: getStickyHeaderIndexes(groupRows),
        virtualItems: [virtualItem(0, 0, 34), virtualItem(1, 300, 34)]
      })
    ).toMatchObject({ groupIndex: 0, groupPush: null })
  })
})

describe('getStickyHeaderRowProps', () => {
  it('positions unpinned rows and marks only a pinned row with a push range', () => {
    const item = { start: 120, size: 38 }
    const slot = { 'data-worktree-virtual-row-start': 120, 'data-worktree-virtual-row-size': 38 }
    expect(getStickyHeaderRowProps(item, false, { start: 1, end: 2 })).toEqual({
      ...slot,
      style: { transform: 'translateY(120px)' }
    })
    expect(getStickyHeaderRowProps(item, true, null)).toEqual(slot)
    expect(getStickyHeaderRowProps(item, true, { start: 564, end: 600 })).toEqual({
      ...slot,
      style: {
        '--worktree-sticky-push-range': '564px 600px',
        '--worktree-sticky-push': '-36px'
      },
      'data-worktree-sticky-push': ''
    })
  })
})

describe('estimateRenderRowSize', () => {
  it('estimates a 27px slot for imported worktree notice rows in compact density', () => {
    const importedRow: RenderRow = {
      type: 'imported-worktrees-card',
      key: 'imported:all-projects',
      placement: 'all-projects',
      hostId: 'local',
      projects: []
    }
    expect(estimateRenderRowSize([importedRow], 0, -1, null, false)).toBe(42)
    expect(estimateRenderRowSize([importedRow], 0, -1, null, true)).toBe(27)

    const groupHeaderRow: RenderRow = {
      type: 'header',
      key: 'group:g1',
      label: 'Group 1',
      count: 1,
      icon: { kind: 'project' },
      projectGroup: {
        id: 'g1',
        name: 'Group 1',
        parentPath: null,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      },
      projectGroupDepth: 0
    }
    const rows: RenderRow[] = [groupHeaderRow, importedRow]
    // 34px first header + 42px default notice = 76px vs 34px + 27px compact notice = 61px.
    expect(getProjectGroupHeaderSectionEndByGroupId({ rows, firstHeaderIndex: 0 }).get('g1')).toBe(
      76
    )
    expect(
      getProjectGroupHeaderSectionEndByGroupId({
        rows,
        firstHeaderIndex: 0,
        compactDensity: true
      }).get('g1')
    ).toBe(61)
  })
})
