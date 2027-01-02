// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import * as listing from './file-explorer-directory-listing'
import { useFileExplorerTree } from './useFileExplorerTree'
import { processFileExplorerFsPayload } from '../watching/file-explorer-watch-reconcile'
import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'

const root = '/repo'
const listed = (...entries: DirEntry[]): listing.FileExplorerDirectoryListing => ({
  entries,
  operationOwner: { kind: 'local' }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('clears a rechecked directory while preserving a newer mark on its sibling', async () => {
  const visible = '/repo/visible'
  const sibling = '/repo/sibling'
  const expanded = new Set([visible, sibling])
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<listing.FileExplorerDirectoryListing>()
  vi.spyOn(listing, 'readFileExplorerDirectory').mockImplementation(async (_id, _root, path) => {
    if (path === root) {
      return listed()
    }
    if (path === sibling) {
      started.resolve()
    }
    return pending.promise
  })
  const { result } = renderHook(() => useFileExplorerTree(root, expanded))
  await act(async () => {
    result.current.setDirCache({ [visible]: { children: [] }, [sibling]: { children: [] } })
  })
  result.current.markDirsStale([visible, sibling])
  await act(async () => {
    const refresh = result.current.refreshTree()
    await started.promise
    result.current.markDirsStale([sibling])
    pending.resolve(listed({ name: 'fresh', isDirectory: false, isSymlink: false }))
    expect(await refresh).toBe('refreshed')
  })
  expect(result.current.dirCache[visible].children[0]?.name).toBe('fresh')
  expect(result.current.isDirStale(sibling)).toBe(true)
  expect(result.current.isDirStale(visible)).toBe(false)
})

it('rechecks a scoped alias after a late pre-retarget parent read and trusts a fresh listing', async () => {
  const parent = '/repo/links'
  const alias = '/repo/links/alias'
  const directory = (name: string) => ({ name, isDirectory: true, isSymlink: false })
  let target = 'old'
  let contents = 'before'
  const parentListing = () =>
    listed(directory('old'), directory('new'), {
      ...directory('alias'),
      isSymlink: true,
      symlinkTargetName: target
    })
  const read = vi
    .spyOn(listing, 'readFileExplorerDirectory')
    .mockImplementation(async (_id, _root, path) => {
      if (path === root) {
        return listed(directory('links'))
      }
      if (path === parent) {
        return parentListing()
      }
      if (path === alias) {
        return listed(directory(contents))
      }
      throw new Error(`Unexpected read of ${path}`)
    })
  const expanded = new Set([alias])
  const { result } = renderHook(() => useFileExplorerTree(root, expanded))
  const event = (change: FsChangeEvent) =>
    act(async () => {
      const reads: Promise<unknown>[] = []
      processFileExplorerFsPayload({
        ...result.current,
        currentWorktreePath: root,
        worktreeId: 'links',
        expanded,
        displayRootPath: alias,
        cache: result.current.dirCache,
        setSelectedPath: () => {},
        payload: { worktreePath: root, events: [change] },
        refreshDir: (path) => reads.push(result.current.refreshDir(path)),
        refreshTree: () => reads.push(result.current.refreshTree())
      })
      await Promise.all(reads)
    })
  await act(async () => {
    await result.current.refreshDir(parent)
    await result.current.refreshTree()
  })
  const pending = Promise.withResolvers<listing.FileExplorerDirectoryListing>()
  read.mockImplementationOnce(() => pending.promise)
  const oldListing = parentListing()
  let parentRead: Promise<void>
  act(() => {
    parentRead = result.current.refreshDir(parent)
  })
  target = 'new'
  await event({ kind: 'update', absolutePath: alias })
  await act(async () => {
    pending.resolve(oldListing)
    await parentRead
  })
  contents = 'after'
  await event({ kind: 'create', absolutePath: `${parent}/new/after` })
  expect(result.current.dirCache[alias].children[0]?.name).toBe('after')

  await act(() => result.current.refreshDir(parent))
  const verified = result.current.dirCache[alias]
  await event({ kind: 'create', absolutePath: `${parent}/old/unrelated` })
  expect(result.current.dirCache[alias]).toBe(verified)

  // The refresh skips the closed parent, so its row can predate a retarget no event reported.
  await act(async () => {
    await result.current.refreshTree()
  })
  target = 'old'
  contents = 'retargeted'
  await event({ kind: 'create', absolutePath: `${parent}/old/later` })
  expect(result.current.dirCache[alias].children[0]?.name).toBe('retargeted')
})

it('finishes a running full refresh when a closed root link changes during its root read', async () => {
  const busy = '/repo/busy'
  const rootListing = listed(
    { name: 'busy', isDirectory: true, isSymlink: false },
    { name: 'link', isDirectory: true, isSymlink: true, symlinkTargetName: 'busy' }
  )
  let contents = 'before'
  const read = vi
    .spyOn(listing, 'readFileExplorerDirectory')
    .mockImplementation(async (_id, _root, path) =>
      path === root ? rootListing : listed({ name: contents, isDirectory: false, isSymlink: false })
    )
  const expanded = new Set([busy])
  const { result } = renderHook(() => useFileExplorerTree(root, expanded))
  await act(async () => {
    await result.current.refreshTree()
  })
  contents = 'after'
  const pending = Promise.withResolvers<listing.FileExplorerDirectoryListing>()
  read.mockImplementationOnce(() => pending.promise)
  let queuedFullRefresh = false
  await act(async () => {
    const refresh = result.current.refreshTree()
    processFileExplorerFsPayload({
      ...result.current,
      currentWorktreePath: root,
      worktreeId: 'links',
      expanded,
      cache: result.current.dirCache,
      setSelectedPath: () => {},
      payload: { worktreePath: root, events: [{ kind: 'update', absolutePath: '/repo/link' }] },
      refreshDir: () => {},
      refreshTree: () => {
        queuedFullRefresh = true
      }
    })
    pending.resolve(rootListing)
    expect(await refresh).toBe('refreshed')
  })
  expect(result.current.dirCache[busy].children[0]?.name).toBe('after')
  expect(queuedFullRefresh).toBe(true)
})
