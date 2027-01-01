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

const openFile = vi.fn()

beforeEach(() => {
  useAppStore.setState({ openFile })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** A browser on a server that answers file clicks with `resolution` and lists every folder but `slow` at once. */
async function browseServer(resolution: object) {
  let answerSlow = (): void => {}
  callRuntimeRpc.mockImplementation(async (_target, method, params) => {
    if (method === 'files.resolveTerminalPath') {
      return { worktree: 'wt-1', exists: true, isDirectory: false, ...resolution }
    }
    if (params.path.endsWith('/slow')) {
      await new Promise<void>((resolve) => (answerSlow = resolve))
    }
    return { resolvedPath: params.path, entries: [], pathFlavor: 'posix' }
  })
  const { result } = renderHook(() =>
    useFileExplorerHostBrowser({ visitKey: '1', source: runtime, ...workspace, filter })
  )
  await vi.waitFor(() => expect(result.current.listing).not.toBeNull())
  const click = (entry: DirEntry) => act(async () => result.current.activateEntry(entry))
  return { result, click, answerSlow: () => act(async () => answerSlow()) }
}

it("opens an outside file read-only, by the host's single-file grant and canonical path", async () => {
  const { click } = await browseServer({
    relativePath: null,
    openTarget: {
      kind: 'absolute-file',
      provider: 'local',
      absolutePath: '/srv/real/notes.txt',
      grantId: 'grant-1'
    }
  })
  await click(file('notes.txt'))

  expect(openFile.mock.calls[0]?.[0]).toMatchObject({
    filePath: '/srv/real/notes.txt',
    relativePath: '/srv/real/notes.txt',
    runtimeEnvironmentId: 'env-1',
    terminalArtifactGrantId: 'grant-1',
    readOnly: true,
    hostBrowse: true
  })
})

it('opens what a server reaches through a workspace link read-only, as the link may lead out', async () => {
  const { click } = await browseServer({
    relativePath: 'a.ts',
    openTarget: { kind: 'worktree-file', provider: 'local', relativePath: 'a.ts' }
  })
  await click(file('plain.ts'))
  await click(file('link.ts', true))
  await click(folder('linked', true))
  await click(folder('nested'))
  await click(file('inner.ts'))

  expect(openFile.mock.calls.map(([opened]) => [opened.readOnly, opened.hostBrowse])).toEqual([
    [undefined, undefined],
    [true, true],
    [true, true]
  ])
})

it('a file click drops the folder still loading', async () => {
  const { result, click, answerSlow } = await browseServer({
    relativePath: 'a.ts',
    openTarget: { kind: 'worktree-file', provider: 'local', relativePath: 'a.ts' }
  })
  await click(folder('slow'))
  await click(file('a.ts'))
  expect(result.current.loading).toBe(false)
  await answerSlow()

  expect(openFile).toHaveBeenCalledOnce()
  expect(result.current.listing?.resolvedPath).toBe(workspace.worktreePath)
})

it('opens a local outside file by its resolved path, which a repointed link cannot change', () => {
  const opened = (path: string, realPath: string) =>
    hostFileToOpen(
      { kind: 'local' },
      workspace,
      { path, throughLink: true },
      { kind: 'file', realPath, workspaceRelativePath: null }
    ).filePath
  expect(opened('/home/allen/codes/link.txt', '/srv/real.txt')).toBe('/srv/real.txt')
  // Windows resolves a mapped drive to its share, whose name would need its own approval.
  expect(opened('Z:\\notes.txt', '\\\\nas\\team\\notes.txt')).toBe('Z:\\notes.txt')
})

it('keeps a backslash in a POSIX workspace file name', () => {
  expect(
    hostFileToOpen(
      { kind: 'local' },
      workspace,
      { path: '/home/allen/codes/a\\b.txt', throughLink: false },
      { kind: 'file', realPath: '/home/allen/codes/a\\b.txt', workspaceRelativePath: 'a\\b.txt' }
    ).relativePath
  ).toBe('a\\b.txt')
})

it('asks a host, which trims the path, for the folder whose own name ends in a space', async () => {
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
