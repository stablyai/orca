// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { useFileExplorerVisibleRowProjection } from './useFileExplorerVisibleRowProjection'

// #79932 (STA-33868) rescanned retained collapsed listings on every cache update.
it('projects a sibling refresh without inspecting collapsed children', () => {
  const settings = useAppStore.getState().settings
  useAppStore.setState({ settings: { ...settings!, showGitIgnoredFiles: false } })
  let reads = 0
  const expanded = new Set(['/r/open'])
  const cache: Record<string, DirCache> = {
    '/r': {
      children: ['closed', 'open', 'node_modules'].map((name) => ({
        name,
        path: `/r/${name}`,
        relativePath: name,
        isDirectory: true,
        depth: 0
      }))
    },
    '/r/closed': {
      children: Array.from({ length: 2000 }, (_, index) => ({
        get name() {
          reads++
          return String(index)
        },
        path: `/r/closed/${index}`,
        relativePath: `closed/${index}`,
        isDirectory: false,
        depth: 1
      }))
    }
  }
  const hook = renderHook(
    (listings) => useFileExplorerVisibleRowProjection('w', '/r', listings, expanded, false, true),
    { initialProps: cache }
  )
  try {
    expect(hook.result.current.rowProjection.hasPath('/r/node_modules')).toBe(false)
    expect(reads).toBe(0)
    const children = ['src', 'node_modules'].map((name) => ({
      name,
      path: `/r/open/${name}`,
      relativePath: `open/${name}`,
      isDirectory: true,
      depth: 1
    }))
    hook.rerender({ ...cache, '/r/open': { children } })
    const projection = () => hook.result.current.rowProjection
    expect(projection().getVisibleCount()).toBe(2)
    expect(projection().hasPath('/r/open/src')).toBe(true)
    for (const showGitIgnoredFiles of [true, false]) {
      act(() => useAppStore.setState({ settings: { ...settings!, showGitIgnoredFiles } }))
      expect(projection().hasPath('/r/open/node_modules')).toBe(showGitIgnoredFiles)
      expect(projection().getVisibleCount()).toBe(showGitIgnoredFiles ? 5 : 2)
    }
    expect(reads).toBe(0)
  } finally {
    hook.unmount()
    useAppStore.setState({ settings })
  }
})
