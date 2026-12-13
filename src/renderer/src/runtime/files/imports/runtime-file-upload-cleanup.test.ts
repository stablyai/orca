// An upload is a person's act and may wake a WSL host Orca stopped idle; the cleanup that follows
// it (temp file delete, partial-directory rollback) is not, and must never wake one on its own.
import { beforeEach, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const { calls } = vi.hoisted(() => ({
  calls: new Array<{ method: string; params: unknown; options: { background?: boolean } }>()
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    params: unknown,
    options: { background?: boolean }
  ) => {
    calls.push({ method, params, options })
    return method === 'status.get'
      ? { runtimeId: 'wsl-runtime', capabilities: ['files.mutationOwnership.v1'] }
      : {}
  }
}))
vi.mock('../../../../../shared/file-write/file-mutation-ownership', () => ({
  assertFileMutationOwnershipCapability: () => {}
}))
vi.mock('../metadata/runtime-file-metadata-client', () => ({
  runtimePathExists: async () => false
}))

const { uploadRuntimeFileWithoutClobber } = await import('./runtime-file-upload-client')
const { importExternalPathsToRuntime } = await import('./runtime-file-import-client')

const environmentId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const target = { kind: 'environment' as const, environmentId }
const identity = { byteLength: 1, inode: 1, deviceId: 1, modifiedAtMs: 1 }
const uploadExternalFileToRuntime = vi.fn(async () => ({ byteLength: 1 }))

beforeEach(() => {
  calls.length = 0
  uploadExternalFileToRuntime.mockReset().mockResolvedValue({ byteLength: 1 })
  vi.stubGlobal('window', {
    api: {
      fs: {
        uploadExternalFileToRuntime,
        stageExternalPathsForRuntimeUpload: async () => ({
          sources: [
            {
              status: 'staged',
              kind: 'directory',
              name: 'shots',
              sourcePath: '/local/shots',
              entries: [
                { kind: 'directory', relativePath: '' },
                { kind: 'file', relativePath: 'a.png', ...identity }
              ]
            }
          ]
        })
      }
    }
  })
})

const background = (method: string) =>
  calls.filter((call) => call.method === method).map((call) => call.options.background === true)

it('commits a person’s upload as theirs, and deletes its temp file without waking the host', async () => {
  const session = {
    target,
    expectedEnvironmentPairingRevision: 3,
    expectedEnvironmentConnectionGeneration: 0,
    expectedEnvironmentRuntimeId: 'wsl-runtime',
    assertCurrent: () => {}
  }
  const source = { sourceRootPath: '/local/a.png', entryRelativePath: '', expected: identity }
  await uploadRuntimeFileWithoutClobber(session, 'wt', '.orca/drops/a.png', source)
  expect(background('files.commitUpload')).toEqual([false])
  expect(background('files.delete')).toEqual([true])

  calls.length = 0
  uploadExternalFileToRuntime.mockRejectedValueOnce(new Error('host went away'))
  await expect(
    uploadRuntimeFileWithoutClobber(session, 'wt', '.orca/drops/a.png', source)
  ).rejects.toThrow('host went away')
  expect(background('files.delete')).toEqual([true])
})

it('rolls back a partly uploaded directory without waking the host', async () => {
  uploadExternalFileToRuntime.mockRejectedValue(new Error('host went away'))
  const { results } = await importExternalPathsToRuntime(
    { target, worktreeId: 'wt', worktreePath: '/home/me/repo' },
    ['/local/shots'],
    '/home/me/repo/.orca/drops'
  )
  expect(results).toMatchObject([{ status: 'failed' }])
  expect(background('files.createDirNoClobber')).toEqual([false])
  const deletes = calls.filter((call) => call.method === 'files.delete')
  expect(deletes.map(({ params, options }) => [params, options.background])).toEqual([
    [expect.objectContaining({ recursive: false }), true],
    [expect.objectContaining({ relativePath: '.orca/drops/shots', recursive: true }), true]
  ])
})
