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
import { fileExplorerStartingWslDistro } from './file-explorer-wake-reads'

const ROOT = '\\\\wsl.localhost\\orca-qa-g2\\home\\qa\\proj'
const STOPPED = new Error(
  "WSL distro 'orca-qa-g2' is not running. Retry, or open a terminal in it, to start it."
)

afterEach(() => {
  cleanup()
  reads.pending.length = 0
})

function listing(names: string[]): FileExplorerDirectoryListing {
  return {
    entries: names.map((name) => ({ name, isDirectory: false, isSymlink: false })),
    operationOwner: { kind: 'local' }
  }
}

function mountSwitchWake() {
  const hook = renderHook(() => useFileExplorerTree(ROOT, new Set<string>(), 'folder:g2'))
  // The user's own switch: the reset's root read may start the stopped distro.
  act(() => hook.result.current.resetAndLoad({ wakeWslDistro: true }))
  return hook
}

describe('a workspace-switch wake read of a stopped WSL distro', () => {
  it('is not replaced by a background refresh the stopped distro refuses', async () => {
    const hook = mountSwitchWake()
    // Coverage debt or a watcher event asks for a background relist while the distro boots.
    act(() => {
      void hook.result.current.refreshTree()
    })
    for (const read of reads.pending.filter((r) => !r.wake)) {
      await act(async () => read.reject(STOPPED))
    }
    const wakeRead = reads.pending.find((r) => r.wake)!
    await act(async () => wakeRead.resolve(listing(['README.md'])))

    expect(hook.result.current.rootError).toBeNull()
    expect(hook.result.current.dirCache[ROOT].children.map((n) => n.name)).toEqual(['README.md'])
    expect(reads.pending.filter((r) => r.dirPath === ROOT && !r.wake)).toEqual([])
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
})
