import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getLocalImageCacheKey } from '@/components/editor/document-images/local-image-src-path'
import type { FileLinkTarget } from '../files/terminal-file-link-target'
import { loadTerminalFilePeek } from './terminal-file-peek-content'

const localRead = vi.fn(async () => {
  throw new Error('read this computer')
})
const rpcCall = vi.fn(async (_request: { method: string; params?: unknown }): Promise<unknown> => {
  throw new Error('offline')
})
const pairHost = (pairingRevision: number) =>
  replaceRuntimeEnvironmentRevisions([{ id: 'peek-env', createdAt: 1, pairingRevision }])

function remoteTarget(
  absolutePath: string,
  fileContext: Partial<FileLinkTarget['fileContext']> = {}
): FileLinkTarget {
  return {
    absolutePath,
    line: null,
    column: null,
    fileContext: {
      target: { kind: 'environment', environmentId: 'peek-env' },
      worktreeId: 'folder:notes',
      worktreePath: '/workspace',
      sourceHostResolved: true,
      ...fileContext
    },
    isRemoteRuntimePath: true,
    cacheKey: 'peek',
    isKnownWorktreeRoot: false
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  pairHost(1)
  vi.stubGlobal('window', {
    api: {
      fs: { stat: localRead, readFileChunk: localRead, readDir: localRead, readFile: localRead },
      runtimeEnvironments: { call: rpcCall }
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  replaceRuntimeEnvironmentRevisions([])
})

// Why: the same path can exist on this computer, and showing it would pass off the wrong file.
it.each([
  ['outside the workspace', remoteTarget('/outside/file.ts')],
  ['without a workspace', remoteTarget('/workspace/file.ts', { worktreeId: null })],
  [
    'with no known host',
    remoteTarget('/workspace/file.ts', { target: { kind: 'local' }, sourceHostResolved: false })
  ],
  [
    'on an SSH host no server answers for',
    remoteTarget('/workspace/file.ts', { target: { kind: 'local' }, connectionId: 'ssh-1' })
  ]
])('never reads this computer for a host file %s', async (_name, target) => {
  expect(await loadTerminalFilePeek(target, new AbortController().signal)).toBeNull()
  expect(localRead).not.toHaveBeenCalled()
  expect(rpcCall).not.toHaveBeenCalled()
})

it('never falls back to this computer when a Windows host cannot answer', async () => {
  const target = remoteTarget('c:\\notes\\src\\example.ts', { worktreePath: 'C:\\Notes' })
  expect(await loadTerminalFilePeek(target, new AbortController().signal)).toEqual({
    kind: 'notice',
    path: 'c:\\notes\\src\\example.ts',
    reason: 'unreadable'
  })
  expect(rpcCall).toHaveBeenCalled()
  expect(localRead).not.toHaveBeenCalled()
})

it('never reads on from a host paired again after the preview started', async () => {
  const asked: string[] = []
  rpcCall.mockImplementation(async ({ method }) => {
    asked.push(method)
    if (method === 'status.get') {
      return createCompatibleRuntimeStatusResponse('runtime-1')
    }
    if (method === 'files.stat') {
      pairHost(2)
      return { id: method, ok: true, result: { size: 3, isDirectory: false, mtime: 1 } }
    }
    return {
      id: method,
      ok: true,
      result: { contentBase64: btoa('new'), bytesRead: 3, eof: true }
    }
  })
  const target = remoteTarget('/workspace/file.ts')
  expect(await loadTerminalFilePeek(target, new AbortController().signal)).toMatchObject({
    kind: 'notice',
    reason: 'unreadable'
  })
  expect(asked).toContain('files.stat')
  expect(asked).not.toContain('files.readChunk')
})

it('never reuses an image cached from the host before it was paired again', async () => {
  rpcCall.mockImplementation(async ({ method }) =>
    method === 'status.get'
      ? createCompatibleRuntimeStatusResponse('runtime-1')
      : { id: method, ok: true, result: { size: 3, isDirectory: false, mtime: 1 } }
  )
  const imageCacheKey = async () => {
    const content = await loadTerminalFilePeek(
      remoteTarget('/workspace/shot.png'),
      new AbortController().signal
    )
    if (content?.kind !== 'image') {
      throw new Error('expected an image preview')
    }
    return getLocalImageCacheKey(content.path, undefined, content.fileContext)
  }
  const before = await imageCacheKey()
  expect(await imageCacheKey()).toBe(before)
  pairHost(2)
  expect(await imageCacheKey()).not.toBe(before)
})
