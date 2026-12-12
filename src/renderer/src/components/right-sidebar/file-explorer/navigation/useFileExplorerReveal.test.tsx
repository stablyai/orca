// @vitest-environment happy-dom
import { StrictMode, useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { DirCache, TreeNode } from '../tree/file-explorer-types'
import { useNameMatchRowActions } from '../combined-search/use-name-match-row-actions'
import { createFileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { EMPTY_FILE_EXPLORER_LOADING_DIRS } from '../tree/file-explorer-dir-load-state'
import { useFileExplorerReveal } from './useFileExplorerReveal'

vi.mock('@/runtime/hosts/platform/worktree-host-folds-unicode-spellings', () => ({
  worktreeHostFoldsUnicodeSpellings: () => true
}))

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

describe('reveal ended by the user closing a folder', () => {
  it('clears the request instead of waiting for ancestors it will no longer open', () => {
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/other']) } })
    const clear = vi.fn()
    const { rerender } = renderHook(() => {
      const virtualizer = useVirtualizer<HTMLDivElement, Element>({
        count: 0,
        getScrollElement: () => null,
        estimateSize: () => 22
      })
      useFileExplorerReveal({
        activeWorktreeId: 'W',
        worktreePath: '/r',
        pendingExplorerReveal: REVEAL,
        clearPendingExplorerReveal: clear,
        expanded: NO_EXPANDED,
        dirCache: DIR_CACHE,
        loadingDirPaths: EMPTY_FILE_EXPLORER_LOADING_DIRS,
        rootCache: ROOT,
        rowProjection: NO_ROWS,
        loadDir: async () => true,
        setSelectedPath: ignore,
        setFlashingPath: ignore,
        flashTimeoutRef: FLASH_TIMEOUT,
        virtualizer
      })
    })
    expect(clear).not.toHaveBeenCalled()

    act(() => useAppStore.setState({ expandedDirs: { W: new Set(['/r/other']) } }))
    rerender()

    expect(clear).toHaveBeenCalledWith(REVEAL)
  })

  it('still reveals the target when an unrelated folder closes mid-reveal', () => {
    const NFC = 'caf\u00e9'
    const NFD = 'cafe\u0301'
    const reveal = { worktreeId: 'W', filePath: `/r/${NFC}/sub/f.ts`, requestId: 2 }
    const dir = (path: string, isDirectory = true): TreeNode => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      return { name, path, relativePath: path.slice(3), isDirectory, depth: 0 }
    }
    const listed = {
      root: { children: [dir(`/r/${NFD}`), dir('/r/other')] },
      cafe: { children: [dir(`/r/${NFD}/sub`)] },
      sub: { children: [dir(`/r/${NFD}/sub/f.ts`, false)] }
    }
    const loadDir = async (): Promise<boolean> => true
    const selected = vi.fn()
    useAppStore.setState({ expandedDirs: { W: new Set(['/r/other']) } })
    const initialDirCache: Record<string, DirCache> = { '/r': listed.root }
    const { rerender } = renderHook(
      ({ dirCache }: { dirCache: Record<string, DirCache> }) => {
        const [pending, setPending] = useState<typeof reveal | null>(reveal)
        const virtualizer = useVirtualizer<HTMLDivElement, Element>({
          count: 0,
          getScrollElement: () => null,
          estimateSize: () => 22
        })
        const expanded = useAppStore((state) => state.expandedDirs.W) ?? NO_EXPANDED
        useFileExplorerReveal({
          activeWorktreeId: 'W',
          worktreePath: '/r',
          pendingExplorerReveal: pending,
          clearPendingExplorerReveal: () => setPending(null),
          expanded,
          dirCache,
          loadingDirPaths: EMPTY_FILE_EXPLORER_LOADING_DIRS,
          rootCache: dirCache['/r'],
          rowProjection: createFileExplorerRowProjection(
            Object.values(dirCache).flatMap((listing) => listing.children)
          ),
          loadDir,
          setSelectedPath: selected,
          setFlashingPath: ignore,
          flashTimeoutRef: FLASH_TIMEOUT,
          virtualizer
        })
      },
      { initialProps: { dirCache: initialDirCache } }
    )

    act(() => {
      const { W } = useAppStore.getState().expandedDirs
      useAppStore.setState({ expandedDirs: { W: new Set([...W].filter((p) => p !== '/r/other')) } })
    })
    rerender({ dirCache: { '/r': listed.root, [`/r/${NFD}`]: listed.cafe } })
    rerender({
      dirCache: { '/r': listed.root, [`/r/${NFD}`]: listed.cafe, [`/r/${NFD}/sub`]: listed.sub }
    })

    expect(selected).toHaveBeenCalledWith(`/r/${NFD}/sub/f.ts`)
  })
})

describe('inline actions owned by an explorer reveal', () => {
  const folder = ROOT.children[0]
  const file: TreeNode = {
    name: 'f.ts',
    path: '/r/a/f.ts',
    relativePath: 'a/f.ts',
    isDirectory: false,
    depth: 1
  }
  const expanded = new Set([folder.path])
  const settledCache = (exists: boolean) => ({
    ...DIR_CACHE,
    [folder.path]: { children: exists ? [file] : [] }
  })

  it.each(['failed', 'canceled', 'superseded'] as const)(
    'requires a new rename after a %s reveal, even when the row reappears',
    async (outcome) => {
      const startRename = vi.fn()
      const selected = vi.fn()
      const { result, rerender } = renderHook(
        ({ exists, loading }: { exists: boolean; loading: boolean }) => {
          const pendingExplorerReveal = useAppStore((state) => state.pendingExplorerReveal)
          const clearPendingExplorerReveal = useAppStore(
            (state) => state.clearPendingExplorerReveal
          )
          const rowProjection = createFileExplorerRowProjection(exists ? [folder, file] : [folder])
          const virtualizer = useVirtualizer<HTMLDivElement, Element>({
            count: 0,
            getScrollElement: () => null,
            estimateSize: () => 22
          })
          useFileExplorerReveal({
            activeWorktreeId: 'W',
            worktreePath: '/r',
            pendingExplorerReveal,
            clearPendingExplorerReveal,
            expanded,
            dirCache: settledCache(exists),
            loadingDirPaths: loading ? expanded : EMPTY_FILE_EXPLORER_LOADING_DIRS,
            rootCache: ROOT,
            rowProjection,
            loadDir: async () => true,
            setSelectedPath: selected,
            setFlashingPath: ignore,
            flashTimeoutRef: FLASH_TIMEOUT,
            virtualizer
          })
          return useNameMatchRowActions({
            activeWorktreeId: 'W',
            searchActive: false,
            clearSearch: ignore,
            displayRootPath: '/r',
            pathOwner: 'local',
            connectionId: null,
            runtimeDownloadContext: null,
            deleteShortcutLabel: '',
            canOpenInOrcaBrowser: () => false,
            openNode: ignore,
            pinNode: ignore,
            startNewInTree: ignore,
            startRenameInTree: startRename,
            duplicate: ignore,
            requestDelete: ignore
          })
        },
        { initialProps: { exists: false, loading: outcome !== 'failed' } }
      )

      act(() => result.current.startRename(file))
      if (outcome === 'canceled') {
        act(() => useAppStore.getState().clearPendingExplorerReveal())
      } else if (outcome === 'superseded') {
        act(() => useAppStore.getState().revealInExplorer('W', file.path))
      } else {
        expect(selected).toHaveBeenCalledExactlyOnceWith(folder.path)
        expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
      }
      rerender({ exists: true, loading: false })
      await flushContinuations()
      expect(startRename).not.toHaveBeenCalled()

      act(() => result.current.startRename(file))
      await flushContinuations()
      expect(startRename).toHaveBeenCalledExactlyOnceWith(file)
    }
  )
})

describe('automatic reveal of a renamed file', () => {
  const folder = ROOT.children[0]
  const fileNode = (name: string): TreeNode => ({
    name,
    path: `/r/a/${name}`,
    relativePath: `a/${name}`,
    isDirectory: false,
    depth: 1
  })
  const expanded = new Set([folder.path])

  function renderRenamedFileReveal(refreshFolder: Promise<DirCache>) {
    const selected = vi.fn()
    const forcedLoads: string[] = []
    useAppStore.setState({
      pendingExplorerReveal: {
        worktreeId: 'W',
        filePath: '/r/a/after.txt',
        requestId: 1,
        flash: false
      }
    })
    renderHook(() => {
      const [folderEntry, setFolderEntry] = useState<DirCache>({
        children: [fileNode('before.txt')]
      })
      const pendingExplorerReveal = useAppStore((state) => state.pendingExplorerReveal)
      const clearPendingExplorerReveal = useAppStore((state) => state.clearPendingExplorerReveal)
      const virtualizer = useVirtualizer<HTMLDivElement, Element>({
        count: 0,
        getScrollElement: () => null,
        estimateSize: () => 22
      })
      useFileExplorerReveal({
        activeWorktreeId: 'W',
        worktreePath: '/r',
        pendingExplorerReveal,
        clearPendingExplorerReveal,
        expanded,
        dirCache: { ...DIR_CACHE, [folder.path]: folderEntry },
        loadingDirPaths: EMPTY_FILE_EXPLORER_LOADING_DIRS,
        rootCache: ROOT,
        rowProjection: createFileExplorerRowProjection([folder, ...folderEntry.children]),
        loadDir: async (dirPath, _depth, options) => {
          if (!options?.force) {
            return true
          }
          forcedLoads.push(dirPath)
          setFolderEntry(await refreshFolder)
          return true
        },
        setSelectedPath: selected,
        setFlashingPath: ignore,
        flashTimeoutRef: FLASH_TIMEOUT,
        virtualizer
      })
    })
    return { selected, forcedLoads }
  }

  it('selects the renamed file once the folder refresh resolves, not its folder', async () => {
    let finishRefresh: (value: DirCache) => void = ignore
    const { selected, forcedLoads } = renderRenamedFileReveal(
      new Promise((resolve) => {
        finishRefresh = resolve
      })
    )
    await flushContinuations()
    expect(forcedLoads).toEqual([folder.path])
    expect(selected).not.toHaveBeenCalled()

    finishRefresh({ children: [fileNode('after.txt')] })
    await flushContinuations()
    expect(selected).toHaveBeenCalledExactlyOnceWith('/r/a/after.txt')
    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
  })

  it('drops the reveal when the folder refresh records a read error', async () => {
    const { selected, forcedLoads } = renderRenamedFileReveal(
      Promise.resolve({ children: [fileNode('before.txt')], error: 'listing failed' })
    )
    await flushContinuations()
    expect(forcedLoads).toEqual([folder.path])
    expect(selected).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
  })
})
