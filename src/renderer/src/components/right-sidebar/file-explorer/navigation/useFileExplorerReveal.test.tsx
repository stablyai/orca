// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { DirCache } from '../tree/file-explorer-types'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { EMPTY_FILE_EXPLORER_LOADING_DIRS } from '../tree/file-explorer-dir-load-state'
import { useFileExplorerReveal } from './useFileExplorerReveal'

const initial = useAppStore.getState()
const REVEAL = { worktreeId: 'W', filePath: '/r/a/b/f.ts', requestId: 1 }
const ROOT: DirCache = {
  children: [{ name: 'a', path: '/r/a', relativePath: 'a', isDirectory: true, depth: 0 }]
}
const DIR_CACHE = { '/r': ROOT }
const NO_EXPANDED = new Set<string>()
const NO_ROWS = createFileExplorerRowProjection([])
const FLASH_TIMEOUT = { current: null }
const ignore = (): void => {}

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

/** Every load is a cache hit, so the expansion resumes in a microtask after each await. */
function useRevealWithCachedDirs(loads: string[]) {
  const virtualizer = useVirtualizer<HTMLDivElement, Element>({
    count: 0,
    getScrollElement: () => null,
    estimateSize: () => 22
  })
  return useFileExplorerReveal({
    activeWorktreeId: 'W',
    worktreePath: '/r',
    pendingExplorerReveal: REVEAL,
    clearPendingExplorerReveal: ignore,
    expanded: NO_EXPANDED,
    dirCache: DIR_CACHE,
    loadingDirPaths: EMPTY_FILE_EXPLORER_LOADING_DIRS,
    rootCache: ROOT,
    rowProjection: NO_ROWS,
    loadDir: async (dirPath) => {
      loads.push(dirPath)
      return true
    },
    setSelectedPath: ignore,
    setFlashingPath: ignore,
    flashTimeoutRef: FLASH_TIMEOUT,
    virtualizer
  })
}

const flushContinuations = (): Promise<void> => act(async () => {})

describe('reveal expansion ownership', () => {
  it('starts no ancestor read after the tree unmounts mid-expansion', async () => {
    const loads: string[] = []
    const hook = renderHook(() => useRevealWithCachedDirs(loads))
    hook.unmount()
    await flushContinuations()

    expect(loads).toEqual(['/r'])
  })

  it('still expands once a StrictMode remount takes ownership back', async () => {
    const loads: string[] = []
    renderHook(() => useRevealWithCachedDirs(loads), { wrapper: StrictMode })
    await flushContinuations()

    expect(loads).toEqual(['/r', '/r', '/r/a', '/r/a/b'])
  })
})
