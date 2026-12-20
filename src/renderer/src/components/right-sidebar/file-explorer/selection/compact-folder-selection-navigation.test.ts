// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  createFileExplorerRowProjectionFromParts,
  type VisibleExplorerRow
} from '../tree/file-explorer-row-projection'
import type { TreeNode } from '../tree/file-explorer-types'
import { updateFileExplorerSelection } from './file-explorer-selection'
import { resolveFileExplorerNavigationTarget } from './file-explorer-keyboard-navigation'

function node(name: string, path: string, relativePath: string, depth: number): TreeNode {
  return { name, path, relativePath, isDirectory: true, depth }
}

// Visible rows for the `a/b/c` single-child chain with `c` expanded, plus a `d` sibling.
const compactRows: VisibleExplorerRow[] = [
  {
    ...node('c', '/repo/a/b/c', 'a/b/c', 3),
    segments: [
      node('a', '/repo/a', 'a', 1),
      node('b', '/repo/a/b', 'a/b', 2),
      node('c', '/repo/a/b/c', 'a/b/c', 3)
    ]
  },
  node('d', '/repo/d', 'd', 1)
]

describe('compact folder selection ordering', () => {
  it('includes every compact segment in tree order for range selection', () => {
    const projection = createFileExplorerRowProjectionFromParts(compactRows, new Map())
    const afterClickingA = {
      activePath: '/repo/a',
      anchorPath: '/repo/a',
      selectedPaths: new Set(['/repo/a'])
    }
    const next = updateFileExplorerSelection(
      afterClickingA,
      projection.getOrderedPaths('/repo/a', '/repo/a/b/c'),
      '/repo/a/b/c',
      'range'
    )
    expect([...next.selectedPaths]).toEqual(['/repo/a', '/repo/a/b', '/repo/a/b/c'])
    expect(next.activePath).toBe('/repo/a/b/c')
    expect(next.anchorPath).toBe('/repo/a')
  })

  it('recovers focus to the nearest remaining segment when the active one toggles off', () => {
    const projection = createFileExplorerRowProjectionFromParts(compactRows, new Map())
    const current = {
      activePath: '/repo/a',
      anchorPath: '/repo/a',
      selectedPaths: new Set(['/repo/a', '/repo/a/b'])
    }
    const next = updateFileExplorerSelection(
      current,
      projection.getOrderedPaths('/repo/a', '/repo/a'),
      '/repo/a',
      'toggle'
    )
    expect([...next.selectedPaths]).toEqual(['/repo/a/b'])
    expect(next.activePath).toBe('/repo/a/b')
    expect(next.anchorPath).toBe('/repo/a/b')
  })

  it('keeps additive ranges inclusive across compact segments', () => {
    const projection = createFileExplorerRowProjectionFromParts(compactRows, new Map())
    const afterClickingA = {
      activePath: '/repo/a',
      anchorPath: '/repo/a',
      selectedPaths: new Set(['/repo/a'])
    }
    const next = updateFileExplorerSelection(
      afterClickingA,
      projection.getOrderedPaths('/repo/a', '/repo/a/b/c'),
      '/repo/a/b/c',
      'additive-range'
    )
    expect([...next.selectedPaths]).toEqual(['/repo/a', '/repo/a/b', '/repo/a/b/c'])
    expect(next.anchorPath).toBe('/repo/a')
  })

  it('keeps one path per plain row when folders are not compacted', () => {
    const plain: TreeNode[] = [node('c', '/repo/a/b/c', 'a/b/c', 3), node('d', '/repo/d', 'd', 1)]
    const projection = createFileExplorerRowProjectionFromParts(plain, new Map())
    expect(projection.getOrderedPaths('/repo/a/b/c', '/repo/d')).toEqual(['/repo/a/b/c', '/repo/d'])
  })
})

describe('ArrowLeft on focused compact segments', () => {
  const projection = createFileExplorerRowProjectionFromParts(compactRows, new Map())
  const isExpanded = vi.fn(() => true)

  it('ignores the collapse fallback on a non-tail segment', () => {
    const resolved = resolveFileExplorerNavigationTarget({
      key: 'ArrowLeft',
      currentIndex: 0,
      rowProjection: projection,
      total: 2,
      isExpanded,
      focusedCompactPath: '/repo/a'
    })
    expect(resolved).toEqual({ type: 'no-op' })
  })

  it('collapses the row tail when the tail segment is focused', () => {
    const resolved = resolveFileExplorerNavigationTarget({
      key: 'ArrowLeft',
      currentIndex: 0,
      rowProjection: projection,
      total: 2,
      isExpanded,
      focusedCompactPath: '/repo/a/b/c'
    })
    expect(resolved).toEqual({ type: 'toggle-collapse', currentIndex: 0, dirPath: '/repo/a/b/c' })
  })

  it('still collapses a plain expanded row', () => {
    const resolved = resolveFileExplorerNavigationTarget({
      key: 'ArrowLeft',
      currentIndex: 1,
      rowProjection: projection,
      total: 2,
      isExpanded
    })
    expect(resolved).toEqual({ type: 'toggle-collapse', currentIndex: 1, dirPath: '/repo/d' })
  })
})
