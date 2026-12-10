// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as DirectoryListingModule from './file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from './file-explorer-directory-listing'

type HeldRead = {
  dirPath: string
  wake: boolean
  resolve: (listing: FileExplorerDirectoryListing) => void
  reject: (error: Error) => void
}
const reads = vi.hoisted((): { pending: HeldRead[] } => ({ pending: [] }))
vi.mock('./file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (
    _worktreeId: unknown,
    _worktreePath: unknown,
    dirPath: string,
    options: { wakeWslDistro?: boolean } = {}
  ) =>
    new Promise<FileExplorerDirectoryListing>((resolve, reject) =>
      reads.pending.push({ dirPath, wake: options.wakeWslDistro === true, resolve, reject })
    )
}))

import { useFileExplorerTree } from './useFileExplorerTree'
import { createFileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import {
  FILE_EXPLORER_ROOT_FRESH_MS,
  FILE_EXPLORER_WAKE_WAIT_MS,
  fileExplorerStartingWslDistro,
  fileExplorerWakeReadToAwait,
  isFileExplorerRootFreshOrWaking,
  trackFileExplorerWakeRead
} from './file-explorer-wake-reads'

const ROOT = '\\\\wsl.localhost\\orca-qa-g2\\home\\qa\\proj'
const STOPPED = new Error(
  "WSL distro 'orca-qa-g2' is not running. Retry, or open a terminal in it, to start it."
)

afterEach(() => {
  cleanup()
  reads.pending.length = 0
  vi.useRealTimers()
})

function listing(names: string[]): FileExplorerDirectoryListing {
  return {
    entries: names.map((name) => ({ name, isDirectory: false, isSymlink: false })),
    operationOwner: { kind: 'local' }
  }
}

function mountSwitchWake(root = ROOT) {
  const hook = renderHook(() => useFileExplorerTree(root, new Set<string>(), 'folder:g2'))
  // The user's own switch: the reset's root read may start the stopped distro.
  act(() => hook.result.current.resetAndLoad({ wakeWslDistro: true }))
  return hook
}

describe('a workspace-switch wake read of a stopped WSL distro', () => {
  it('is not replaced by a background refresh the stopped distro refuses, which re-reads after', async () => {
    const hook = mountSwitchWake()
    // Coverage debt or a watcher event asks for a background relist while the distro boots.
    let refreshed: Promise<unknown> | undefined
    act(() => {
      refreshed = hook.result.current.refreshTree()
    })
    expect(reads.pending.map((r) => r.wake)).toEqual([true])
    await act(async () => reads.pending.shift()!.resolve(listing(['README.md'])))
    // Requested during the boot, the refresh may not take the boot's listing: it reads afresh.
    expect(reads.pending.map((r) => [r.dirPath, r.wake])).toEqual([[ROOT, false]])
    await act(async () => reads.pending.shift()!.resolve(listing(['README.md', 'new.ts'])))
    await act(async () => {
      await refreshed
    })

    expect(hook.result.current.rootError).toBeNull()
    expect(hook.result.current.dirCache[ROOT].children.map((n) => n.name)).toEqual([
      'README.md',
      'new.ts'
    ])
  })

  it('waits at most the bound, then reads and shows that read, releasing later reads', async () => {
    vi.useFakeTimers()
    const hook = mountSwitchWake()
    act(() => {
      void hook.result.current.refreshTree()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_EXPLORER_WAKE_WAIT_MS)
    })
    expect(reads.pending.map((r) => r.wake)).toEqual([true, false])
    await act(async () => reads.pending[1].reject(STOPPED))
    expect(hook.result.current.rootError).toContain('is not running')
    // The unanswered boot no longer holds anyone, nor claims to be starting the distro.
    expect(fileExplorerStartingWslDistro(ROOT)).toBeNull()
  })

  it('never waits on a root outside WSL', async () => {
    const local = '/Users/qa/proj'
    const hook = mountSwitchWake(local)
    act(() => {
      void hook.result.current.refreshTree()
    })
    expect(reads.pending.map((r) => [r.dirPath, r.wake])).toEqual([
      [local, true],
      [local, false]
    ])
  })

  it('calls the root fresh while waking and right after it listed, then stale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    mountSwitchWake()
    expect(isFileExplorerRootFreshOrWaking(ROOT)).toBe(true)
    await act(async () => reads.pending.shift()!.resolve(listing(['README.md'])))
    expect(isFileExplorerRootFreshOrWaking(ROOT)).toBe(true)
    vi.setSystemTime(Date.now() + FILE_EXPLORER_ROOT_FRESH_MS)
    expect(isFileExplorerRootFreshOrWaking(ROOT)).toBe(false)
  })

  it('holds a background read of an expanded folder until the root listed, then reads it', async () => {
    const hook = mountSwitchWake()
    const src = `${ROOT}\\src`
    let loaded: Promise<boolean> | undefined
    act(() => {
      loaded = hook.result.current.loadDir(src, 0, { force: true })
    })
    // Read now, the stopped distro would refuse it and mark the folder "not running".
    expect(reads.pending.map((r) => r.dirPath)).toEqual([ROOT])
    await act(async () => reads.pending.shift()!.resolve(listing(['src'])))
    expect(reads.pending.map((r) => [r.dirPath, r.wake])).toEqual([[src, false]])
    await act(async () => reads.pending.shift()!.resolve(listing(['a.ts'])))
    await expect(loaded).resolves.toBe(true)
    expect(hook.result.current.dirCache[src].error).toBeUndefined()
  })

  it('names the distro it is starting until the read settles', async () => {
    const hook = mountSwitchWake()
    expect(fileExplorerStartingWslDistro(ROOT)).toBe('orca-qa-g2')
    await act(async () => reads.pending[0].resolve(listing(['README.md'])))
    expect(fileExplorerStartingWslDistro(ROOT)).toBeNull()
    expect(hook.result.current.rootError).toBeNull()
  })

  it('lets a later background read run once the wake read settled', async () => {
    const hook = mountSwitchWake()
    await act(async () => reads.pending.shift()!.resolve(listing(['README.md'])))
    act(() => {
      void hook.result.current.refreshTree()
    })
    expect(reads.pending.map((r) => [r.dirPath, r.wake])).toEqual([[ROOT, false]])
  })

  it("clears a refused root's 'not running' as soon as Retry's wake read starts", async () => {
    const hook = renderHook(() => useFileExplorerTree(ROOT, new Set<string>(), 'folder:g2'))
    act(() => hook.result.current.resetAndLoad())
    await act(async () => reads.pending.shift()!.reject(STOPPED))
    expect(hook.result.current.rootError).toContain('is not running')

    act(() => {
      void hook.result.current.refreshDir(ROOT, { wakeWslDistro: true })
    })
    // "Starting…" now speaks for the root; the refusal must not show beside it.
    expect(hook.result.current.rootError).toBeNull()
    expect(hook.result.current.dirCache[ROOT].error).toBeUndefined()
    await act(async () => reads.pending.shift()!.resolve(listing(['README.md'])))
  })

  async function refusedRoot(root: string) {
    const hook = renderHook(() => useFileExplorerTree(root, new Set<string>(), 'folder:g2'))
    act(() => hook.result.current.resetAndLoad())
    await act(async () => reads.pending.shift()!.reject(STOPPED))
    expect(hook.result.current.rootError).toContain('is not running')
    return hook
  }

  it("puts a failed wake read's own error back after the clear", async () => {
    const hook = await refusedRoot(ROOT)
    act(() => {
      void hook.result.current.refreshDir(ROOT, { wakeWslDistro: true })
    })
    expect(hook.result.current.rootError).toBeNull()
    await act(async () => reads.pending.shift()!.reject(new Error('Access is denied.')))
    expect(hook.result.current.rootError).toContain('Access is denied.')
    expect(hook.result.current.dirCache[ROOT].error).toContain('Access is denied.')
  })

  it("keeps a non-WSL root's error while its Retry reads", async () => {
    const local = '/Users/qa/proj'
    const hook = await refusedRoot(local)
    act(() => {
      void hook.result.current.refreshDir(local, { wakeWslDistro: true })
    })
    expect(hook.result.current.rootError).toContain('is not running')
    expect(hook.result.current.dirCache[local].error).toContain('is not running')
  })

  it("keeps a WSL root's error while a background re-read runs", async () => {
    const hook = await refusedRoot(ROOT)
    act(() => {
      void hook.result.current.refreshDir(ROOT)
    })
    expect(hook.result.current.rootError).toContain('is not running')
    expect(hook.result.current.dirCache[ROOT].error).toContain('is not running')
  })
})

describe('a timed-out wake read whose workspace is gone', () => {
  it('reports superseded instead of read after the tracker resets', async () => {
    vi.useFakeTimers()
    const tracker = createFileExplorerDirLoadTracker()
    trackFileExplorerWakeRead(tracker, ROOT, tracker.begin(ROOT))
    const wait = fileExplorerWakeReadToAwait(tracker, ROOT, ROOT)
    expect(wait).not.toBeNull()

    tracker.reset()
    await vi.advanceTimersByTimeAsync(FILE_EXPLORER_WAKE_WAIT_MS)

    await expect(wait).resolves.toBe('superseded')
  })

  it('still reads after the bound in the same workspace', async () => {
    vi.useFakeTimers()
    const tracker = createFileExplorerDirLoadTracker()
    trackFileExplorerWakeRead(tracker, ROOT, tracker.begin(ROOT))
    const wait = fileExplorerWakeReadToAwait(tracker, ROOT, ROOT)

    await vi.advanceTimersByTimeAsync(FILE_EXPLORER_WAKE_WAIT_MS)

    await expect(wait).resolves.toBe('read')
  })

  it("does not let the stale read replace the next workspace's root error", async () => {
    vi.useFakeTimers()
    const hook = renderHook(() => useFileExplorerTree(ROOT, new Set<string>(), 'folder:g2'))
    act(() => hook.result.current.resetAndLoad({ wakeWslDistro: true }))
    // A background refresh of this workspace queues behind its wake read.
    act(() => {
      void hook.result.current.refreshTree()
    })
    expect(reads.pending.map((r) => r.wake)).toEqual([true])

    // Switching workspaces resets the tracker and starts the next session's root read.
    act(() => hook.result.current.resetAndLoad())
    expect(reads.pending.map((r) => r.wake)).toEqual([true, false])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_EXPLORER_WAKE_WAIT_MS)
    })
    // The stale refresh must not start a read in the new session.
    expect(reads.pending.map((r) => r.wake)).toEqual([true, false])

    await act(async () => reads.pending[1].reject(STOPPED))
    expect(hook.result.current.rootError).toContain('is not running')
  })
})
