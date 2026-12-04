import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  hasTabGroupSplitSeam,
  resolveTabGroupEdgesById,
  resolveTabGroupEdgeTouch,
  seamCornersFromEdges,
  shouldShowPaneCardBorder,
  tabGroupOverlaySeamCornerClasses,
  tabGroupSeamCornerClasses
} from './tab-group-frame'

describe('tab-group split seam edges and corners', () => {
  it('keeps all corners square on a single group', () => {
    const layout: TabGroupLayoutNode = { type: 'leaf', groupId: 'g1' }
    const edges = resolveTabGroupEdgeTouch(layout, 'g1')
    expect(edges).toEqual({ top: true, right: true, bottom: true, left: true })
    const corners = seamCornersFromEdges(edges!)
    expect(corners).toEqual({
      topLeft: false,
      topRight: false,
      bottomRight: false,
      bottomLeft: false
    })
    expect(tabGroupSeamCornerClasses(corners)).toBe('')
    expect(tabGroupOverlaySeamCornerClasses(corners)).toBe('')
  })

  it('rounds only seam-facing corners on a 2-group horizontal split', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    }
    const byId = resolveTabGroupEdgesById(layout)
    expect(byId.get('left')).toEqual({ top: true, right: false, bottom: true, left: true })
    expect(byId.get('right')).toEqual({ top: true, right: true, bottom: true, left: false })

    const leftCorners = seamCornersFromEdges(byId.get('left')!)
    const rightCorners = seamCornersFromEdges(byId.get('right')!)
    expect(tabGroupSeamCornerClasses(leftCorners)).toBe('rounded-tr-lg rounded-br-lg')
    expect(tabGroupOverlaySeamCornerClasses(leftCorners)).toBe('rounded-br-lg')
    expect(tabGroupSeamCornerClasses(rightCorners)).toBe('rounded-tl-lg rounded-bl-lg')
    expect(tabGroupOverlaySeamCornerClasses(rightCorners)).toBe('rounded-bl-lg')
  })

  it('rounds only seam-facing corners on a 2-group vertical split', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'vertical',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'top' },
      second: { type: 'leaf', groupId: 'bottom' }
    }
    const byId = resolveTabGroupEdgesById(layout)
    expect(byId.get('top')).toEqual({ top: true, right: true, bottom: false, left: true })
    expect(byId.get('bottom')).toEqual({ top: false, right: true, bottom: true, left: true })

    expect(tabGroupSeamCornerClasses(seamCornersFromEdges(byId.get('top')!))).toBe(
      'rounded-br-lg rounded-bl-lg'
    )
    expect(tabGroupOverlaySeamCornerClasses(seamCornersFromEdges(byId.get('top')!))).toBe(
      'rounded-b-lg'
    )
    expect(tabGroupSeamCornerClasses(seamCornersFromEdges(byId.get('bottom')!))).toBe(
      'rounded-tl-lg rounded-tr-lg'
    )
    expect(tabGroupOverlaySeamCornerClasses(seamCornersFromEdges(byId.get('bottom')!))).toBe('')
  })

  it('keeps outer window corners square and rounds T-junction corners on a 3-group split', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'top-right' },
        second: { type: 'leaf', groupId: 'bottom-right' }
      }
    }
    const byId = resolveTabGroupEdgesById(layout)
    expect(byId.get('left')).toEqual({ top: true, right: false, bottom: true, left: true })
    expect(byId.get('top-right')).toEqual({ top: true, right: true, bottom: false, left: false })
    expect(byId.get('bottom-right')).toEqual({ top: false, right: true, bottom: true, left: false })

    expect(tabGroupSeamCornerClasses(seamCornersFromEdges(byId.get('left')!))).toBe(
      'rounded-tr-lg rounded-br-lg'
    )
    expect(tabGroupSeamCornerClasses(seamCornersFromEdges(byId.get('top-right')!))).toBe(
      'rounded-tl-lg rounded-br-lg rounded-bl-lg'
    )
    expect(tabGroupSeamCornerClasses(seamCornersFromEdges(byId.get('bottom-right')!))).toBe(
      'rounded-tl-lg rounded-tr-lg rounded-bl-lg'
    )
    expect(tabGroupOverlaySeamCornerClasses(seamCornersFromEdges(byId.get('top-right')!))).toBe(
      'rounded-b-lg'
    )
    expect(tabGroupOverlaySeamCornerClasses(seamCornersFromEdges(byId.get('bottom-right')!))).toBe(
      'rounded-bl-lg'
    )
    expect(resolveTabGroupEdgeTouch(layout, 'missing')).toBeNull()
  })

  it('keeps exactly one outer square corner per quadrant in a 2x2 grid', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'tl' },
        second: { type: 'leaf', groupId: 'bl' }
      },
      second: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'tr' },
        second: { type: 'leaf', groupId: 'br' }
      }
    }
    const byId = resolveTabGroupEdgesById(layout)
    expect(seamCornersFromEdges(byId.get('tl')!)).toEqual({
      topLeft: false,
      topRight: true,
      bottomRight: true,
      bottomLeft: true
    })
    expect(seamCornersFromEdges(byId.get('tr')!)).toEqual({
      topLeft: true,
      topRight: false,
      bottomRight: true,
      bottomLeft: true
    })
    expect(seamCornersFromEdges(byId.get('br')!)).toEqual({
      topLeft: true,
      topRight: true,
      bottomRight: false,
      bottomLeft: true
    })
    expect(seamCornersFromEdges(byId.get('bl')!)).toEqual({
      topLeft: true,
      topRight: true,
      bottomRight: true,
      bottomLeft: false
    })
  })

  it('enables the 6px split seam only for main-window split groups', () => {
    expect(hasTabGroupSplitSeam('repo::/wt', false)).toBe(false)
    expect(hasTabGroupSplitSeam('repo::/wt', true)).toBe(true)
    expect(hasTabGroupSplitSeam(FLOATING_TERMINAL_WORKTREE_ID, true)).toBe(false)
  })
})

describe('shouldShowPaneCardBorder', () => {
  it('hides the border only when the workspace has one group with one pane', () => {
    expect(shouldShowPaneCardBorder({ hasSplitGroups: false, hasMultiplePanes: false })).toBe(false)
    expect(shouldShowPaneCardBorder({ hasSplitGroups: false, hasMultiplePanes: true })).toBe(true)
    expect(shouldShowPaneCardBorder({ hasSplitGroups: true, hasMultiplePanes: false })).toBe(true)
    expect(shouldShowPaneCardBorder({ hasSplitGroups: true, hasMultiplePanes: true })).toBe(true)
  })
})
