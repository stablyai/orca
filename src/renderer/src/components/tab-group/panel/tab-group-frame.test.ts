import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveTabGroupEdgesById, tabGroupPaneFrameAttributes } from './tab-group-frame'

const SAMPLE_TREES: readonly TabGroupLayoutNode[] = [
  { type: 'leaf', groupId: 'single' },
  {
    type: 'split',
    direction: 'horizontal',
    ratio: 0.5,
    first: { type: 'leaf', groupId: 'left' },
    second: { type: 'leaf', groupId: 'right' }
  },
  {
    type: 'split',
    direction: 'vertical',
    ratio: 0.5,
    first: { type: 'leaf', groupId: 'top' },
    second: { type: 'leaf', groupId: 'bottom' }
  },
  {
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
]

describe('tab-group split edge derivation', () => {
  it('flushes exactly the pane-card sides that touch the workspace edge, cached per layout', () => {
    for (const layout of SAMPLE_TREES) {
      const firstPass = resolveTabGroupEdgesById(layout)
      expect(resolveTabGroupEdgesById(layout)).toBe(firstPass)
      for (const edges of firstPass.values()) {
        const frame = tabGroupPaneFrameAttributes(edges, layout.type === 'split')
        expect(frame['data-flush-right'] === '').toBe(edges.right)
        expect(frame['data-flush-bottom'] === '').toBe(edges.bottom)
        expect(frame['data-flush-left'] === '').toBe(edges.left)
        expect(frame['data-hide-single-pane-border'] === '').toBe(layout.type === 'leaf')
      }
    }

    const tJunction = resolveTabGroupEdgesById(SAMPLE_TREES[3])
    expect(tJunction.get('left')).toEqual({ top: true, right: false, bottom: true, left: true })
    expect(tJunction.get('top-right')).toEqual({
      top: true,
      right: true,
      bottom: false,
      left: false
    })
    expect(tJunction.get('bottom-right')).toEqual({
      top: false,
      right: true,
      bottom: true,
      left: false
    })
  })
})
