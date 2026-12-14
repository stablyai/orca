import { describe, expect, it } from 'vitest'
import { statRuntimePath } from './runtime-file-metadata-client'
import { getRemoteFileArgs } from '../runtime-file-routing'
import {
  installRuntimeFileClientEnvironment,
  fsStat,
  runtimeEnvironmentCall,
  type RuntimeRpcRequest
} from '../runtime-file-client-test-harness'

installRuntimeFileClientEnvironment()

const ok = (result: unknown): unknown => ({ id: 'rpc', ok: true, result })
const scratchPath = `/tmp/chat-scratch/${'a'.repeat(32)}/drop.md`
const context = {
  target: { kind: 'environment' as const, environmentId: 'env-1' },
  worktreeId: 'registered-worktree',
  worktreePath: '/workspace'
}

describe('runtime file metadata workspace proof', () => {
  it('keeps scratch stats unverified when containment is requested', async () => {
    runtimeEnvironmentCall.mockResolvedValue(
      ok({ size: 4, isDirectory: false, isFile: true, isInsideWorkspace: true, mtime: 1 })
    )
    const remoteArgs = getRemoteFileArgs(context, scratchPath)

    expect(remoteArgs).toMatchObject({
      worktreeId: 'registered-worktree',
      worktreeSelector: `path:/tmp/chat-scratch/${'a'.repeat(32)}`
    })

    const stat = await statRuntimePath(context, scratchPath, undefined, {
      requireWorkspaceContainment: true
    })

    const request = runtimeEnvironmentCall.mock.calls
      .map(([args]) => args as RuntimeRpcRequest)
      .find(({ method }) => method === 'files.stat')
    expect(request?.params).toMatchObject({
      worktree: `path:/tmp/chat-scratch/${'a'.repeat(32)}`,
      relativePath: 'drop.md',
      verifyWorkspaceContainment: true
    })
    expect(stat.isInsideWorkspace).toBeUndefined()
  })

  it('keeps ordinary scratch-file stats on the existing path selector', async () => {
    runtimeEnvironmentCall.mockResolvedValue(
      ok({ size: 4, isDirectory: false, isFile: true, mtime: 1 })
    )

    const stat = await statRuntimePath(context, scratchPath)
    const request = runtimeEnvironmentCall.mock.calls
      .map(([args]) => args as RuntimeRpcRequest)
      .find(({ method }) => method === 'files.stat')

    expect(stat).toMatchObject({ size: 4, isFile: true })
    expect(request?.params).toEqual({
      worktree: `path:/tmp/chat-scratch/${'a'.repeat(32)}`,
      relativePath: 'drop.md'
    })
  })
  it('marks an incomplete modern-host proof echo as stale', async () => {
    runtimeEnvironmentCall.mockResolvedValue(
      ok({
        size: 4,
        isDirectory: false,
        isFile: true,
        isInsideWorkspace: true,
        mtime: 1,
        verifiedWorkspace: { workspaceId: 'registered-worktree', executionHostId: 'local' }
      })
    )

    const stat = await statRuntimePath(context, '/workspace/note.md', undefined, {
      requireWorkspaceContainment: true
    })
    const request = runtimeEnvironmentCall.mock.calls
      .map(([args]) => args as RuntimeRpcRequest)
      .find(({ method }) => method === 'files.stat')

    expect(request?.params).toMatchObject({
      workspaceProof: {
        workspaceId: 'registered-worktree',
        executionHostId: 'local',
        expectedRootPath: '/workspace',
        expectedFilePath: '/workspace/note.md'
      }
    })
    expect(stat.isInsideWorkspace).toBe(false)
    expect(stat.workspaceProofStatus).toBe('stale')
  })

  it('keeps an exact current-host proof verified', async () => {
    runtimeEnvironmentCall.mockResolvedValue(
      ok({
        size: 4,
        isDirectory: false,
        isFile: true,
        isInsideWorkspace: true,
        workspaceProofStatus: 'verified',
        mtime: 1,
        verifiedWorkspace: {
          workspaceId: 'registered-worktree',
          executionHostId: 'local',
          expectedRootPath: '/workspace',
          expectedFilePath: '/workspace/note.md'
        }
      })
    )

    const stat = await statRuntimePath(context, '/workspace/note.md', undefined, {
      requireWorkspaceContainment: true
    })

    expect(stat.isInsideWorkspace).toBe(true)
    expect(stat.workspaceProofStatus).toBe('verified')
  })

  it('distinguishes a host with no containment capability from a rejected proof', async () => {
    runtimeEnvironmentCall.mockResolvedValue(
      ok({ size: 4, isDirectory: false, isFile: true, isInsideWorkspace: true, mtime: 1 })
    )

    const stat = await statRuntimePath(context, '/workspace/note.md', undefined, {
      requireWorkspaceContainment: true
    })

    expect(stat.isInsideWorkspace).toBeUndefined()
    expect(stat.workspaceProofStatus).toBe('unsupported')
  })

  it('sends the captured workspace root and file through local fs:stat', async () => {
    const localContext = {
      target: { kind: 'local' as const },
      worktreeId: 'folder:local-workspace',
      worktreePath: 'C:\\workspace'
    }
    fsStat.mockResolvedValue({
      size: 4,
      isDirectory: false,
      isFile: true,
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale',
      mtime: 1
    })

    const stat = await statRuntimePath(localContext, 'C:\\workspace\\note.md', undefined, {
      requireWorkspaceContainment: true
    })

    expect(fsStat).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'folder:local-workspace',
        workspaceProof: {
          workspaceId: 'folder:local-workspace',
          executionHostId: 'local',
          expectedRootPath: 'C:\\workspace',
          expectedFilePath: 'C:\\workspace\\note.md'
        }
      })
    )
    expect(stat.workspaceProofStatus).toBe('stale')
  })
})
