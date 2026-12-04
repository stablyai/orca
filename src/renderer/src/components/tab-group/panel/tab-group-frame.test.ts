import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveTabGroupEdgesById, seamCornersFromEdges } from './tab-group-frame'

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

describe('tab-group split seam edge derivation', () => {
  it('derives seam corners from outer edge touch invariants across any tree and caches per layout', () => {
    for (const layout of SAMPLE_TREES) {
      const firstPass = resolveTabGroupEdgesById(layout)
      expect(resolveTabGroupEdgesById(layout)).toBe(firstPass)

      for (const edges of firstPass.values()) {
        const corners = seamCornersFromEdges(edges)
        expect(corners.topLeft).toBe(!edges.top || !edges.left)
        expect(corners.topRight).toBe(!edges.top || !edges.right)
        expect(corners.bottomRight).toBe(!edges.bottom || !edges.right)
        expect(corners.bottomLeft).toBe(!edges.bottom || !edges.left)
      }
    }

    const grid2x2: TabGroupLayoutNode = {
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
    const gridEdges = resolveTabGroupEdgesById(grid2x2)
    const cornerKeys = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const
    for (const [id, expectedSquareCorner] of [
      ['tl', 'topLeft'],
      ['tr', 'topRight'],
      ['br', 'bottomRight'],
      ['bl', 'bottomLeft']
    ] as const) {
      const corners = seamCornersFromEdges(gridEdges.get(id)!)
      const squareCorners = cornerKeys.filter((key) => !corners[key])
      expect(squareCorners).toEqual([expectedSquareCorner])
    }
  })
})
