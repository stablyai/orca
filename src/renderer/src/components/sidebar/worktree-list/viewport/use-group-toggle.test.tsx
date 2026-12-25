// @vitest-environment happy-dom
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import type React from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT,
  type VirtualizedScrollAnchor
} from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { RenderRow } from '../listing/render-row'
import { useGroupToggleWithScrollAnchor } from './use-group-toggle'
import type { ActiveStickyIndexes } from './virtual-rows'

const renderRows: RenderRow[] = [
  {
    type: 'host-header',
    key: 'host:local',
    hostId: 'local',
    kind: 'local',
    label: 'local',
    detail: '',
    health: 'available',
    collapsed: false,
    count: 2
  },
  { type: 'header', key: 'a', label: 'a', count: 1, icon: { kind: 'project' } },
  { type: 'header', key: 'b', label: 'b', count: 1, icon: { kind: 'project' } }
]

// Project A is pinned with its first visible workspace on top; B is visible below.
const recordedAnchor: NonNullable<VirtualizedScrollAnchor> = {
  key: 'wt:a1',
  offset: 4,
  fallbackKeys: ['wt:a2', 'hdr:b', 'hdr:a'],
  scrollTop: 300
}

function renderToggle(activeSticky: Pick<ActiveStickyIndexes, 'groupIndex' | 'hostIndex'>) {
  const scrollElement = document.createElement('div')
  const scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor> = { current: null }
  scrollElement.addEventListener(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, () => {
    scrollAnchorRef.current = { ...recordedAnchor }
  })
  const toggleGroup = vi.fn()
  const { result } = renderHook(() =>
    useGroupToggleWithScrollAnchor({
      scrollRef: { current: scrollElement },
      scrollAnchorRef,
      activeStickyRef: { current: { ...activeSticky, groupPush: null, hostPush: null } },
      renderRows,
      toggleGroup
    })
  )
  return { result, scrollAnchorRef, toggleGroup }
}

describe('useGroupToggleWithScrollAnchor', () => {
  it('lands a section collapse on the pinned heading before the next visible section', () => {
    const { result, scrollAnchorRef, toggleGroup } = renderToggle({ groupIndex: 1, hostIndex: 0 })
    result.current.toggleGroupWithScrollAnchor('a')
    expect(toggleGroup).toHaveBeenCalledWith('a')
    expect(scrollAnchorRef.current?.fallbackKeys).toEqual(['hdr:a', 'host:local', 'wt:a2', 'hdr:b'])
  })

  it('records collapse-all through the same pinned-heading anchor', () => {
    const { result, scrollAnchorRef } = renderToggle({ groupIndex: 1, hostIndex: null })
    result.current.recordSectionToggleScrollAnchor()
    expect(scrollAnchorRef.current).toEqual({
      ...recordedAnchor,
      fallbackKeys: ['hdr:a', 'wt:a2', 'hdr:b']
    })
  })

  it('keeps lineage toggles on the visible-row fallbacks', () => {
    const { result, scrollAnchorRef, toggleGroup } = renderToggle({ groupIndex: 1, hostIndex: 0 })
    render(<button type="button" onClick={result.current.getLineageToggleHandler('lineage:a1')} />)
    fireEvent.click(screen.getByRole('button'))
    expect(toggleGroup).toHaveBeenCalledWith('lineage:a1')
    expect(scrollAnchorRef.current).toEqual(recordedAnchor)
  })
})
