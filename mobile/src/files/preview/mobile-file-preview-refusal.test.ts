import { describe, expect, it, vi } from 'vitest'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { loadMobileFilePreview } from './mobile-file-preview-request'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'

const artifact = {
  source: 'terminalArtifact' as const,
  worktreeId: 'wt-1',
  absolutePath: '/Users/me/Downloads/out.pdf',
  grantId: 'grant-1'
}

function client(reply: RpcResponse) {
  const sendRequest = vi.fn<MobileFilePreviewRpcSender['sendRequest']>(async () => reply)
  return { sendRequest }
}

describe('loadMobileFilePreview for files the preview cannot render', () => {
  it('hands a PDF outside the workspace to the phone viewer without reading it as text', async () => {
    const host = client({ id: '1', ok: true, result: {} })
    await expect(loadMobileFilePreview(host, artifact)).resolves.toEqual({
      status: 'ready',
      kind: 'media',
      media: { source: 'terminalArtifact', artifact, mimeType: 'application/pdf' }
    })
    expect(host.sendRequest).not.toHaveBeenCalled()
  })

  it('marks binary and oversized refusals so the screen shows the file card', async () => {
    const zip = { ...artifact, absolutePath: '/Users/me/Downloads/out.zip' }
    const binary = client({
      id: '1',
      ok: false,
      error: { code: 'runtime_error', message: 'binary_file' }
    })
    await expect(loadMobileFilePreview(binary, zip)).resolves.toMatchObject({
      status: 'error',
      reason: 'binary'
    })
    const large = client({
      id: '1',
      ok: false,
      error: { code: 'runtime_error', message: 'file_too_large' }
    })
    await expect(loadMobileFilePreview(large, 'wt-1', 'logs/huge.log')).resolves.toMatchObject({
      status: 'error',
      reason: 'too_large'
    })
    const missing = client({
      id: '1',
      ok: false,
      error: {
        code: 'runtime_error',
        message: "ENOENT: no such file or directory, open '/repo/binary_file.txt'"
      }
    })
    const result = await loadMobileFilePreview(missing, 'wt-1', 'binary_file.txt')
    expect(result).toMatchObject({ status: 'error' })
    expect(result).not.toHaveProperty('reason')
  })
})
