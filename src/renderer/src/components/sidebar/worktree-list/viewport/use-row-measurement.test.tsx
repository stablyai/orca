// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { LineageRowProjection } from '../listing/lineage-row-projection'
import { getRenderRowKey, type RenderRow } from '../listing/render-row'
import { useVirtualRowMeasurementSync } from './use-row-measurement'
import { useWorktreeListVirtualizer } from './use-virtualizer'

function hostRow(hostId: ExecutionHostId, collapsed: boolean): RenderRow {
  return {
    type: 'host-header',
    key: `host:${hostId}`,
    hostId,
    kind: hostId === 'local' ? 'local' : 'ssh',
    label: hostId,
    detail: '',
    health: 'available',
    collapsed,
    count: 4
  }
}

function groupRow(key: string): RenderRow {
  return { type: 'header', key, label: key, count: 1, icon: { kind: 'project' } }
}

function createProjection(rows: RenderRow[]): LineageRowProjection {
  return {
    frames: rows.map((_, index) => ({
      parent: null,
      root: index,
      end: index,
      left: 0,
      right: 0,
      contentIndent: 0,
      before: 0,
      after: 0,
      closing: 0,
      guides: null
    })),
    hasAnyLineageFamily: false,
    rowIndexByKey: new Map(rows.map((row, index) => [getRenderRowKey(row), index])),
    occurrencesByIdentity: new Map(),
    restoreSignal: `rows:${rows.length}`
  }
}

function createScrollElement(clientHeight: number): HTMLDivElement {
  const element = document.createElement('div')
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: 280 })
  return element
}

function renderStickyMeasurement(args: {
  renderRows: RenderRow[]
  initialScrollOffset: number
  viewportHeight: number
}) {
  const scrollRef = { current: createScrollElement(args.viewportHeight) }
  const scrollOffsetRef = { current: args.initialScrollOffset }
  const scrollAnchorRef: { current: VirtualizedScrollAnchor } = { current: null }
  const projection = createProjection(args.renderRows)
  const programmaticScrollMarks = createProgrammaticScrollMarks()
  const lifted = new Map<string, number>()

  const { result } = renderHook(() => {
    const virtualization = useWorktreeListVirtualizer({
      projection,
      renderRows: args.renderRows,
      lifted,
      firstHeaderIndex: 0,
      scrollRef,
      scrollOffsetRef,
      programmaticScrollMarks
    })
    useVirtualRowMeasurementSync({
      renderRows: args.renderRows,
      virtualization,
      scrollRef,
      scrollOffsetRef,
      scrollAnchorRef,
      shouldSkipScrollAnchorRestore: () => true
    })
    return virtualization.activeStickyRef.current
  })

  return result.current
}

describe('useVirtualRowMeasurementSync sticky host resolution', () => {
  it('clamps a stale scrollOffset after remount when collapsed host rows fit the viewport', () => {
    const activeSticky = renderStickyMeasurement({
      renderRows: [hostRow('local', true), hostRow('ssh:demo-build', true)],
      initialScrollOffset: 500,
      viewportHeight: 600
    })

    expect(activeSticky.hostIndex).toBe(0)
  })

  it('keeps pinning the later host when scrollOffset is within the scrollable range', () => {
    const rows: RenderRow[] = [
      hostRow('local', false),
      ...Array.from({ length: 20 }, (_, i) => groupRow(`local-group-${i}`)),
      hostRow('ssh:demo-build', false),
      ...Array.from({ length: 20 }, (_, i) => groupRow(`remote-group-${i}`))
    ]
    const activeSticky = renderStickyMeasurement({
      renderRows: rows,
      initialScrollOffset: 850,
      viewportHeight: 600
    })

    expect(activeSticky.hostIndex).toBe(21)
  })
})
