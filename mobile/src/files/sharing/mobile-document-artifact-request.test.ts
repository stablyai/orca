import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { createMobileDocumentArtifactRequest } from './mobile-document-artifact-request'
import { resolveMobileFileTabDoc } from '../session-documents/mobile-file-tab-doc'

function workspace(path: string, hostId = 'local'): UnvalidatedRpcRequestPort {
  return {
    sendRequest: async () => ({ id: 'fixture', ok: true, result: { worktree: { path, hostId } } })
  }
}

describe('public document identity and completeness', () => {
  it.each<{ root: string; file: string; host?: ExecutionHostId; key: string }>([
    { root: '/repo', file: '/repo/report.md', key: '/repo/report.md' },
    { root: '/repo', file: 'report.md', key: '/repo/report.md' },
    {
      root: '/repo',
      file: 'report.md',
      host: 'runtime:r1',
      key: '["editor","r1","runtime:r1","/repo/report.md"]'
    },
    {
      root: '/repo',
      file: '/repo/report.md',
      host: 'runtime:r1',
      key: '["editor","r1","runtime:r1","/repo/report.md"]'
    },
    { root: 'C:/repo', file: 'report.md', key: 'C:\\repo\\report.md' }
  ])(
    'keeps the desktop publication identity for $host $file',
    async ({ root, file, host, key }) => {
      const result = await createMobileDocumentArtifactRequest(workspace(root), {
        worktreeId: 'folder:repo',
        path: file,
        name: 'report.md',
        executionHostId: host,
        content: '# Report',
        contentType: 'text/markdown'
      })
      expect(result).toEqual({
        sourceKey: key,
        fileName: 'report.md',
        content: '# Report',
        contentType: 'text/markdown'
      })
    }
  )

  it('refuses a relative file escaping its workspace identity', async () => {
    await expect(
      createMobileDocumentArtifactRequest(workspace('/repo'), {
        worktreeId: 'folder:repo',
        path: '../other.md',
        name: 'other.md',
        content: '# Report',
        contentType: 'text/markdown'
      })
    ).rejects.toThrow('outside its workspace')
  })

  it('refuses a relative identity when its host root cannot be resolved', async () => {
    await expect(
      createMobileDocumentArtifactRequest(workspace(''), {
        worktreeId: 'folder:repo',
        path: 'report.md',
        name: 'report.md',
        content: '# Report',
        contentType: 'text/markdown'
      })
    ).rejects.toThrow('workspace path is unavailable')
  })

  it('keeps the host truncation evidence for an HTML document', async () => {
    const client: UnvalidatedRpcRequestPort = {
      sendRequest: async () => ({
        id: 'fixture',
        ok: true,
        result: { content: '<html>prefix', truncated: true, byteLength: 524289 }
      })
    }
    expect(
      await resolveMobileFileTabDoc(client, { worktreeId: 'wt', relativePath: 'report.html' })
    ).toEqual({
      status: 'ready',
      kind: 'file',
      content: '<html>prefix',
      truncated: true,
      byteLength: 524289
    })
  })
})
