import { afterEach, expect, it, vi } from 'vitest'
import { clearRuntimeCompatibilityCache } from '../../rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import { writeRuntimeFile } from './runtime-file-mutation-client'
import { writeRuntimeFileBytes } from './runtime-file-bytes-write'
import { writeRemoteFileStaged } from './runtime-staged-file-save'

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache()
})

it.each([
  ['text', 'status.get'],
  ['staged', 'files.saveChunk'],
  ['bytes', 'files.writeBase64Chunk']
])('refuses a remote %s save revoked during %s', async (kind, revokeOn) => {
  let approved = true
  let committed = false
  const commits = new Set([
    'files.writeIfUnchanged',
    'files.write',
    'files.saveCommit',
    'files.replaceWithUpload'
  ])
  const call = async ({ method }: { method: string }) => {
    if (method === revokeOn) {
      approved = false
    }
    if (method === 'status.get') {
      return createCompatibleRuntimeStatusResponse()
    }
    if (commits.has(method)) {
      committed = true
    }
    return {
      id: method,
      ok: true,
      result: { saveId: 'temp' },
      _meta: { runtimeId: 'remote-runtime' }
    }
  }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
  const target = { kind: 'environment' as const, environmentId: 'paired' }
  const authorizeRemoteWrite = async () => {
    if (!approved) {
      throw new Error('revoked')
    }
  }
  const context = { target, worktreeId: 'wt', worktreePath: '/repo', authorizeRemoteWrite }
  const save = () => {
    if (kind === 'bytes') {
      return writeRuntimeFileBytes(context, '/repo/task', new Uint8Array([1]), undefined, {})
    }
    if (kind === 'staged') {
      return writeRemoteFileStaged(
        target,
        { relativePath: 'task' },
        'text',
        undefined,
        () => new Error('too large'),
        undefined,
        authorizeRemoteWrite
      )
    }
    return writeRuntimeFile(context, '/repo/task', 'text', undefined, { expectedSignature: 'old' })
  }
  await expect(save()).rejects.toThrow('revoked')
  expect(committed).toBe(false)
})
