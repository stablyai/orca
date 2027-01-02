// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import { readRuntimeHostContact } from '../../hosts/connections/runtime-host-contact-regained'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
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
