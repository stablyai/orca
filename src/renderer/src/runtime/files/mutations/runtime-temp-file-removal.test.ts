// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import { readRuntimeHostContact } from '../../hosts/connections/runtime-host-contact-regained'
import { getRuntimeEnvironmentStatus } from '../../rpc/compatibility/runtime-compatibility-probe'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import { importExternalPathsToRuntime } from '../imports/runtime-file-import-client'
import { uploadRuntimeFileWithoutClobber } from '../imports/runtime-file-upload-client'
import { removeRuntimeTempFile } from './runtime-temp-file-removal'

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([
  ['the first delete does not reach the host', false],
  ['this window already refuses to send it', true]
])('removes the partial file of a cut-off upload once the host is back: %s', async (_, refused) => {
  vi.useFakeTimers({ now: 1_000 })
  const repo = new Set(['README.md'])
  const host = { online: true, runtimeId: 'runtime-1', deletesAsked: 0 }
  const lost = { code: 'remote_runtime_unavailable', message: 'Could not connect.' }
  vi.stubGlobal('api', {
    fs: {
      uploadExternalFileToRuntime: async ({ relativePath }: { relativePath: string }) => {
        repo.add(relativePath)
        host.online = false
        throw new Error('Remote Orca runtime closed the connection.')
      }
    },
    runtimeEnvironments: {
      call: async (call: { method: string; params?: { relativePath?: string } }) => {
        host.deletesAsked += call.method === 'files.delete' ? 1 : 0
        if (!host.online) {
          return { id: call.method, ok: false, error: lost }
        }
        if (call.method === 'files.delete') {
          repo.delete(call.params?.relativePath ?? '')
        }
        return createCompatibleRuntimeStatusResponse(host.runtimeId)
      }
    }
  })
  const hostAnswers = (answers: boolean) =>
    useAppStore.getState().setRuntimeEnvironmentStatus('server', {
      status: answers ? createCompatibleRuntimeStatusResponse(host.runtimeId).result : null,
      checkedAt: 1_000
    })
  hostAnswers(true)

  await expect(
    uploadRuntimeFileWithoutClobber(
      {
        target: { kind: 'environment', environmentId: 'server' },
        expectedEnvironmentPairingRevision: undefined,
        expectedEnvironmentConnectionGeneration: 0,
        expectedEnvironmentRuntimeId: 'runtime-1',
        assertCurrent: () => {
          if (refused && !host.online) {
            throw new Error("Couldn't determine which host owns this workspace.")
          }
        }
      },
      'repo::/srv/app',
      'assets/video.mp4',
      {
        sourceRootPath: '/local/video.mp4',
        entryRelativePath: '',
        expected: { byteLength: 1, inode: 1, deviceId: 1, modifiedAtMs: 1 }
      }
    )
  ).rejects.toThrow('closed the connection')
  hostAnswers(false)
  expect([...repo]).toEqual(['README.md', expect.stringContaining('assets/.orca-upload-')])

  // It answers for a moment and is gone again before the delete reaches it.
  hostAnswers(true)
  hostAnswers(false)
  await vi.advanceTimersByTimeAsync(20)
  expect(repo.size).toBe(2)

  // It comes back restarted, so it is another runtime on the same pairing.
  host.online = true
  host.runtimeId = 'runtime-2'
  hostAnswers(true)
  await vi.waitFor(() => expect([...repo]).toEqual(['README.md']))

  const asked = host.deletesAsked
  hostAnswers(false)
  hostAnswers(true)
  await vi.advanceTimersByTimeAsync(20)
  expect(host.deletesAsked).toBe(asked)
})

it('asks nothing of a host that was paired again, also when the old pairing returns', async () => {
  const call = vi.fn(async () => createCompatibleRuntimeStatusResponse('runtime-1'))
  vi.stubGlobal('api', { runtimeEnvironments: { call } })
  const pair = (pairingRevision: number) =>
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision }])
  const hostAnswers = (answers: boolean) =>
    useAppStore.getState().setRuntimeEnvironmentStatus('server', {
      status: answers ? createCompatibleRuntimeStatusResponse('runtime-1').result : null,
      checkedAt: 1_000
    })
  pair(1)
  hostAnswers(true)
  await removeRuntimeTempFile(
    {
      target: { kind: 'environment', environmentId: 'server' },
      expectedEnvironmentPairingRevision: 1
    },
    { worktree: 'id:repo::/srv/app', relativePath: '.orca-upload-1', recursive: false },
    readRuntimeHostContact('server'),
    () => Promise.reject(new Error('Remote Orca runtime closed the connection.'))
  )
  hostAnswers(false)

  pair(2)
  hostAnswers(true)
  hostAnswers(false)
  pair(1)
  hostAnswers(true)
  expect(call).not.toHaveBeenCalled()
})

const canceledInMain = () =>
  new Error("Error invoking remote method 'fs:uploadExternalFileToRuntime': Error: Upload canceled")
const identity = { byteLength: 1, inode: 1, deviceId: 1, modifiedAtMs: 1 }
const droppedFile = (name: string) => ({
  sourcePath: `/local/${name}`,
  status: 'staged',
  name,
  kind: 'file',
  entries: [{ relativePath: '', kind: 'file', ...identity }]
})

/** Imports `sources` into a fake host; `onRequest` sees each request, as a click landing during it would. */
async function importDrop(
  sources: object[],
  onRequest: (request: string, cancel: (index: number) => void) => void | Promise<void>
) {
  const host = new Set<string>()
  const requests: string[] = []
  const cancels = sources.map(() => new AbortController())
  const request = (method: string, path = ''): void | Promise<void> => {
    requests.push(`${method} ${path}`)
    return onRequest(`${method} ${path}`, (index) => cancels[index].abort())
  }
  vi.stubGlobal('api', {
    fs: {
      stageExternalPathsForRuntimeUpload: async () => ({ sources }),
      onRuntimeUploadProgress: () => () => {},
      cancelRuntimeUpload: async () => {},
      uploadExternalFileToRuntime: async (args: {
        sourceRootPath: string
        entryRelativePath: string
      }) =>
        request('upload', [args.sourceRootPath, args.entryRelativePath].filter(Boolean).join('/'))
    },
    runtimeEnvironments: {
      call: async (call: {
        method: string
        params?: { relativePath?: string; finalRelativePath?: string }
      }) => {
        const path = call.params?.relativePath ?? call.params?.finalRelativePath ?? ''
        try {
          await request(call.method, path)
        } catch (error) {
          return { id: call.method, ok: false, error }
        }
        if (call.method === 'files.stat' && !host.has(path)) {
          return { id: 'stat', ok: false, error: { code: 'not_found', message: 'ENOENT' } }
        }
        if (call.method === 'files.createDirNoClobber') {
          host.add(path)
        } else if (call.method === 'files.delete') {
          host.forEach((held) => held.startsWith(path) && host.delete(held))
        }
        return createCompatibleRuntimeStatusResponse('runtime-1')
      }
    }
  })
  const { results } = await importExternalPathsToRuntime(
    {
      target: { kind: 'environment', environmentId: 'server' },
      worktreeId: 'repo::/srv/app',
      worktreePath: '/srv/app'
    },
    [],
    '/srv/app',
    {
      transfer: {
        signal: new AbortController().signal,
        sourceSignal: (index) => cancels[index].signal,
        onStart: () => {},
        onProgress: () => {},
        onDone: () => {}
      }
    }
  )
  return { host, requests, results }
}

it('leaves nothing of a folder cancelled mid-create and asks nothing for a file that waited', async () => {
  const folder = {
    sourcePath: '/local/photos',
    status: 'staged',
    name: 'photos',
    kind: 'directory',
    entries: ['', 'raw', 'raw/2026'].map((relativePath) => ({ relativePath, kind: 'directory' }))
  }
  const { host, requests, results } = await importDrop(
    [folder, droppedFile('waiting.bin')],
    (request, cancel) => {
      if (request === 'files.createDirNoClobber photos/raw') {
        cancel(0)
        cancel(1)
      }
    }
  )
  expect([...host]).toEqual([])
  expect(requests.filter((request) => /waiting|2026/.test(request))).toEqual([])
  expect(results).toEqual([])
})

it('drops a cancelled file from the results but keeps a failure that lands after the click', async () => {
  const { results } = await importDrop(
    [droppedFile('stopped.bin'), droppedFile('broken.bin')],
    (request, cancel) => {
      if (request === 'upload /local/stopped.bin') {
        cancel(0)
        throw canceledInMain()
      }
      if (request === 'upload /local/broken.bin') {
        cancel(1)
        throw new Error('No space left on device')
      }
    }
  )
  expect(results).toEqual([
    { sourcePath: '/local/broken.bin', status: 'failed', reason: 'No space left on device' }
  ])
})

it('commits nothing when the cancel lands while the commit waits on a status probe', async () => {
  let probing = false
  const { requests, results } = await importDrop(
    [droppedFile('clip.bin')],
    async (request, cancel) => {
      if (request.startsWith('upload')) {
        probing = true
        void getRuntimeEnvironmentStatus('server')
      } else if (probing && request.startsWith('status.get')) {
        probing = false
        await new Promise((resolve) => setTimeout(resolve))
        cancel(0)
      }
    }
  )
  expect(requests.filter((request) => request.startsWith('files.commitUpload'))).toEqual([])
  expect(requests.at(-1)).toContain('files.delete .orca-upload-')
  expect(results).toEqual([])
})

it('reports a folder whose commit fails after the cancel stopped an earlier file', async () => {
  const folder = {
    sourcePath: '/local/photos',
    status: 'staged',
    name: 'photos',
    kind: 'directory',
    entries: [
      { relativePath: '', kind: 'directory' },
      { relativePath: 'a.bin', kind: 'file', ...identity },
      { relativePath: 'b.bin', kind: 'file', ...identity }
    ]
  }
  const stopped = Promise.withResolvers<void>()
  const { host, results } = await importDrop([folder], async (request, cancel) => {
    if (request === 'upload /local/photos/a.bin') {
      await stopped.promise
      throw canceledInMain()
    }
    if (request === 'files.commitUpload photos/b.bin') {
      cancel(0)
      stopped.resolve()
      await new Promise((resolve) => setTimeout(resolve))
      throw Object.assign(new Error('No space left on device'), { code: 'runtime_error' })
    }
  })
  expect([...host]).toEqual([])
  expect(results).toEqual([
    { sourcePath: '/local/photos', status: 'failed', reason: 'No space left on device' }
  ])
})

it('reports a cancelled file the host refuses to remove, not one it will be asked for again', async () => {
  const refusals = [
    Object.assign(new Error('EACCES: permission denied'), { code: 'runtime_error' }),
    Object.assign(new Error('Could not connect.'), { code: 'remote_runtime_unavailable' })
  ]
  const { results } = await importDrop(
    [droppedFile('refused.bin'), droppedFile('offline.bin')],
    (request, cancel) => {
      if (request.startsWith('upload')) {
        cancel(request.endsWith('refused.bin') ? 0 : 1)
        throw canceledInMain()
      }
      if (request.startsWith('files.delete')) {
        throw refusals.shift()
      }
    }
  )
  expect(refusals).toEqual([])
  expect(results).toEqual([
    { sourcePath: '/local/refused.bin', status: 'failed', reason: 'EACCES: permission denied' }
  ])
})

it('reports a cancelled file this window refuses to remove while the host stays connected', async () => {
  const ownerChanged = new Error("Couldn't determine which host owns this workspace.")
  await expect(
    removeRuntimeTempFile(
      {
        target: { kind: 'environment', environmentId: 'server' },
        expectedEnvironmentPairingRevision: undefined
      },
      { worktree: 'id:folder:app', relativePath: '.orca-upload-1', recursive: false },
      readRuntimeHostContact('server'),
      () => Promise.reject(ownerChanged),
      true
    )
  ).rejects.toBe(ownerChanged)
})
