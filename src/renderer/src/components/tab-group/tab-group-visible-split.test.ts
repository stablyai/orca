import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveVisibleSplitNode } from './tab-group-visible-split'

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })

describe('the main layout with the floating leaf hidden', () => {
  it("collapsing the hidden leaf keeps the sibling's real path", () => {
    const first: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: leaf('A'),
      second: leaf('F')
    }
    const root: TabGroupLayoutNode = {
      type: 'split',
      direction: 'vertical',
      first,
      second: leaf('B')
    }

    expect(resolveVisibleSplitNode(first, 'F', 'first')).toEqual({
      node: leaf('A'),
      nodePath: 'first.first'
    })
    expect(resolveVisibleSplitNode(root, 'F', '')).toEqual({ node: root, nodePath: '' })
    expect(resolveVisibleSplitNode(leaf('F'), 'F', '')).toBeNull()
    expect(resolveVisibleSplitNode(first, undefined, 'first')).toEqual({
      node: first,
      nodePath: 'first'
    })
  })
})
