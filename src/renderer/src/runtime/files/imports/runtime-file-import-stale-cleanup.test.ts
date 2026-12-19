// A re-pair mid-import makes the session stale, so its cleanup is never sent. That refusal must
// stay inside the cleanup's own `.catch`: it may not replace the failure that caused the cleanup,
// or abort the import before that failure is reported.
import { beforeEach, expect, it, vi } from 'vitest'

const { sent } = vi.hoisted(() => ({ sent: new Array<string>() }))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    sent.push(method)
    return method === 'status.get' ? { runtimeId: 'runtime-1', capabilities: [] } : {}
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

const target = { kind: 'environment' as const, environmentId: 'server-1' }
const identity = { byteLength: 1, inode: 1, deviceId: 1, modifiedAtMs: 1 }
const stale = { now: false }
const PAIRING_CHANGED = 'Runtime pairing changed; retry the import.'

beforeEach(() => {
  sent.length = 0
  stale.now = false
  vi.stubGlobal('window', {
    api: {
      fs: {
        // The host is re-paired while this file is on the wire.
        uploadExternalFileToRuntime: async () => {
          stale.now = true
          throw new Error('host went away')
        },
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

it('reports the upload’s own failure when its temp-file cleanup is refused as stale', async () => {
  const session = {
    target,
    expectedEnvironmentPairingRevision: 3,
    expectedEnvironmentConnectionGeneration: 0,
    expectedEnvironmentRuntimeId: 'runtime-1',
    assertCurrent: () => {
      if (stale.now) {
        throw new Error(PAIRING_CHANGED)
      }
    }
  }
  await expect(
    uploadRuntimeFileWithoutClobber(session, 'wt', 'a.png', {
      sourceRootPath: '/local/a.png',
      entryRelativePath: '',
      expected: identity
    })
  ).rejects.toThrow('host went away')
  // Stale: nothing goes to a host that may no longer be the one this upload started on.
  expect(sent).not.toContain('files.delete')
})

it('records a failed directory and finishes the import when its rollback is refused as stale', async () => {
  const { results } = await importExternalPathsToRuntime(
    { target, worktreeId: 'wt', worktreePath: '/home/me/repo' },
    ['/local/shots'],
    '/home/me/repo/.orca/drops',
    {
      assertCurrent: () => {
        if (stale.now) {
          throw new Error(PAIRING_CHANGED)
        }
      }
    }
  )
  expect(results).toEqual([
    { sourcePath: '/local/shots', status: 'failed', reason: 'host went away' }
  ])
  expect(sent).not.toContain('files.delete')
})
