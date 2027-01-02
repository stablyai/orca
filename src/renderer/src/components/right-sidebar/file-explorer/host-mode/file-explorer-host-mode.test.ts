// @vitest-environment happy-dom

import { posix } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import { useAppStore } from '@/store'
import {
  fetchHostDirectoryListing,
  hostFileToOpen,
  type HostBrowseSource
} from './file-explorer-host-mode'
import { useFileExplorerHostBrowser } from './use-file-explorer-host-browser'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const workspace = { worktreeId: 'wt-1', worktreePath: '/home/allen/codes' }
const runtime: HostBrowseSource = { kind: 'runtime', environmentId: 'env-1' }
const filter = { query: '', showDotfiles: true }
const folder = (name: string, isSymlink = false): DirEntry => ({
  name,
  isDirectory: true,
  isSymlink
})
const file = (name: string, isSymlink = false): DirEntry => ({
  name,
  isDirectory: false,
  isSymlink
})

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** A browser on a server whose home is a folder in the workspace, and which answers for `/slow` only when told to. */
async function browseServer(
  targetOf = (path: string): object => {
    const relativePath = posix.relative(workspace.worktreePath, path)
    return { kind: 'worktree-file', provider: 'local', relativePath }
  },
  worktreePath = workspace.worktreePath,
  pathFlavor = 'posix'
) {
  let answerSlow = (): void => {}
  callRuntimeRpc.mockImplementation(async (_target, method, params) => {
    if (method === 'files.resolveTerminalPath') {
      const openTarget = targetOf(params.pathText)
      return { worktree: 'wt-1', exists: true, isDirectory: false, relativePath: null, openTarget }
    }
    if (method !== 'files.browseServerDir') {
      // The layout owner's answer to a new tab is not this test's subject.
      return new Promise(() => {})
    }
    if (params.path.endsWith('/slow')) {
      await new Promise<void>((resolve) => (answerSlow = resolve))
    }
    const resolvedPath = params.path.replace('~', '/home/allen/codes/home/allen')
    return { resolvedPath, entries: [], pathFlavor }
  })
  const { result } = renderHook(() =>
    useFileExplorerHostBrowser({
      visitKey: '1',
      source: runtime,
      worktreeId: 'wt-1',
      worktreePath,
      filter
    })
  )
  await vi.waitFor(() => expect(result.current.listing).not.toBeNull())
  const click = (entry: DirEntry) => act(async () => result.current.activateEntry(entry))
  const navigate = (path: string) => act(async () => result.current.navigate(path))
  /** Clicks a file and says whether its tab is read-only and left out of the session. */
  const opensGuarded = async (entry: DirEntry) => {
    useAppStore.setState({ openFiles: [] })
    await click(entry)
    const [opened] = useAppStore.getState().openFiles
    expect(opened?.hostBrowse).toBe(opened?.readOnly)
    return opened?.readOnly === true
  }
  return { result, click, navigate, opensGuarded, answerSlow: () => act(async () => answerSlow()) }
}

it("opens an outside file read-only, by the host's single-file grant and canonical path", async () => {
  const { click } = await browseServer(() => ({
    kind: 'absolute-file',
    provider: 'local',
    absolutePath: '/srv/real/notes.txt',
    grantId: 'grant-1'
  }))
  await click(file('notes.txt'))

  expect(useAppStore.getState().openFiles).toMatchObject([
    {
      filePath: '/srv/real/notes.txt',
      relativePath: '/srv/real/notes.txt',
      runtimeEnvironmentId: 'env-1',
      terminalArtifactGrantId: 'grant-1',
      readOnly: true,
      hostBrowse: true
    }
  ])
})

it('opens a server file below a workspace link read-only, as the link may lead out', async () => {
  const { click, navigate, opensGuarded } = await browseServer()
  expect(await opensGuarded(file('plain.ts'))).toBe(false)
  expect(await opensGuarded(file('link.ts', true))).toBe(true)

  await click(folder('dir', true))
  await click(folder('nested'))
  expect(await opensGuarded(file('a.ts'))).toBe(true)

  // The link was replaced by a real folder, as its new row says.
  await navigate(workspace.worktreePath)
  await click(folder('dir'))
  await click(folder('nested'))
  expect(await opensGuarded(file('a.ts'))).toBe(false)

  // Home names a folder no row was seen for, and so does its parent.
  await navigate('~')
  expect(await opensGuarded(file('a.ts'))).toBe(true)
  await navigate('/home/allen/codes/home')
  expect(await opensGuarded(file('a.ts'))).toBe(true)
})

it('keeps a file below plain folders editable on a Windows server that spells its drive in lower case', async () => {
  const { click, opensGuarded } = await browseServer(
    () => ({ kind: 'worktree-file', provider: 'local', relativePath: 'src/lib/a.ts' }),
    'c:\\repo',
    'win32'
  )
  await click(folder('src'))
  await click(folder('lib'))
  expect(await opensGuarded(file('a.ts'))).toBe(false)
  await click(folder('link', true))
  expect(await opensGuarded(file('a.ts'))).toBe(true)
})

it('a file click drops the folder still loading', async () => {
  const { result, click, answerSlow } = await browseServer()
  await click(folder('slow'))
  await click(file('a.ts'))
  expect(result.current.loading).toBe(false)
  await answerSlow()

  expect(result.current.listing?.resolvedPath).toBe(workspace.worktreePath)
})

it('a later folder click drops a file the editor is still comparing with an open one', async () => {
  const { click } = await browseServer()
  const openFile = useAppStore.getState().openFile
  const editorReady = Promise.withResolvers<void>()
  useAppStore.setState({
    openFile: (opened, options, isCurrentRequest) =>
      editorReady.promise.then(() =>
        isCurrentRequest?.() === false ? undefined : openFile(opened, options, isCurrentRequest)
      )
  })
  await click(file('README.txt'))
  await click(folder('src'))
  await act(async () => editorReady.resolve())

  expect(useAppStore.getState().openFiles).toEqual([])
})

it('starts over when an entry moved before the cursor, which the last page cannot show', async () => {
  const before = {
    resolvedPath: '/srv',
    entries: [file('f'), file('m')],
    pathFlavor: 'posix' as const
  }
  // The dangling link `z` got its target, so the host now sorts it first, as a folder.
  const entries = [folder('z', true), ...before.entries]
  callRuntimeRpc.mockImplementation(async (_target, _method, { after }) => ({
    ...before,
    entries: after ? [] : entries,
    total: 3,
    hasMore: false
  }))
  const listing = await fetchHostDirectoryListing(runtime, '/srv', filter, before)
  expect(listing.entries).toEqual(entries)
})

it('a filter answer is not lost to the filter timer, nor to a late page of a clear that was undone', async () => {
  vi.useFakeTimers()
  let gate = Promise.withResolvers<void>()
  let asked = 0
  callRuntimeRpc.mockImplementation(async (_target, _method, { path, query }) => {
    if (query && ++asked > 1) {
      throw new Error('timed out')
    }
    await (asked && gate.promise)
    const entries = [file(query || 'a')]
    return { resolvedPath: path, entries, pathFlavor: 'posix', total: 9, hasMore: !query }
  })
  const { result, rerender } = renderHook(
    (filter) =>
      useFileExplorerHostBrowser({ visitKey: '1', source: runtime, ...workspace, filter }),
    { initialProps: filter }
  )
  await act(() => vi.advanceTimersByTimeAsync(0))
  rerender({ ...filter, query: 'z' })
  act(() => result.current.loadMore())
  await act(() => vi.advanceTimersByTimeAsync(300))
  await act(async () => gate.resolve())
  expect(result.current.listing?.entries).toEqual([file('z')])

  gate = Promise.withResolvers<void>()
  rerender(filter)
  await act(() => vi.advanceTimersByTimeAsync(300))
  rerender({ ...filter, query: 'z' })
  await act(async () => gate.resolve())
  expect(result.current.listing?.entries).toEqual([file('z')])
})

it('opens a local outside file by its resolved path, which a repointed link cannot change', () => {
  expect(
    hostFileToOpen({ kind: 'local' }, workspace, true, {
      kind: 'file',
      realPath: '/srv/real.txt',
      workspaceRelativePath: null
    })
  ).toMatchObject({ filePath: '/srv/real.txt', readOnly: true })
})

it('keeps a backslash in a POSIX workspace file name', () => {
  expect(
    hostFileToOpen({ kind: 'local' }, workspace, false, {
      kind: 'file',
      realPath: '/home/allen/codes/a\\b.txt',
      workspaceRelativePath: 'a\\b.txt'
    }).relativePath
  ).toBe('a\\b.txt')
})

it('lists the folder whose own name ends in a space on a host that trims the path', async () => {
  const list = async (path: string) => ({
    resolvedPath: posix.resolve(path.trim()),
    entries: [],
    pathFlavor: 'posix'
  })
  callRuntimeRpc.mockImplementation((_target, _method, params) => list(params.path))
  vi.stubGlobal('api', {
    fs: {
      browseHostDir: ({ dirPath }: { dirPath: string }) => list(dirPath),
      resolveHostBrowseEntry: vi.fn()
    }
  })
  for (const source of [{ kind: 'local' } as const, runtime]) {
    expect((await fetchHostDirectoryListing(source, '/srv/foo ', filter)).resolvedPath).toBe(
      '/srv/foo '
    )
  }
})
