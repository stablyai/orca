import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { removeGroupLayoutLeaf } from '#shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { setGroupRatioThroughLayoutOwner } from './tab-group-layout-owner-commands'

const WT = 'repo-1::/work/feature'

it('resizes the dragged split only while it survives a group closing', () => {
  const bc: TabGroupLayoutNode = {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', groupId: 'B' },
    second: { type: 'leaf', groupId: 'C' },
    ratio: 0.4
  }
  const dragged: TabGroupLayoutNode = {
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', groupId: 'A' },
    second: bc,
    ratio: 0.5
  }
  useAppStore.setState({ layoutByWorktree: { [WT]: dragged } })
  expect(setGroupRatioThroughLayoutOwner(WT, dragged, '', 0.7)).toBe(true)
  expect(useAppStore.getState().layoutByWorktree[WT]).toMatchObject({ ratio: 0.7 })

  const survived = removeGroupLayoutLeaf(dragged, 'B')
  if (!survived) {
    throw new Error('closing B emptied the layout')
  }
  useAppStore.setState({ layoutByWorktree: { [WT]: survived } })
  expect(setGroupRatioThroughLayoutOwner(WT, dragged, '', 0.7)).toBe(true)
  expect(useAppStore.getState().layoutByWorktree[WT]).toEqual({
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', groupId: 'A' },
    second: { type: 'leaf', groupId: 'C' },
    ratio: 0.7
  })

  const promoted = removeGroupLayoutLeaf(dragged, 'A')
  if (!promoted) {
    throw new Error('closing A emptied the layout')
  }
  useAppStore.setState({ layoutByWorktree: { [WT]: promoted } })
  expect(setGroupRatioThroughLayoutOwner(WT, dragged, '', 0.7)).toBe(false)
  expect(useAppStore.getState().layoutByWorktree[WT]).toBe(promoted)
  expect(promoted).toMatchObject({ ratio: 0.4 })
})
