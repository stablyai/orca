import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GITHUB_IMAGE_ATTACHMENT_CAPABILITY } from '../../../../shared/github/attachments/image-attachment'
import { captureGitHubImageUpload } from './github-image-upload'

const callRuntimeRpc = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpc(...args)
}))

vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => 1
}))

vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: () => false
}))

vi.mock('@/lib/clipboard/images/image-blob-png', () => ({
  blobToBase64: async () => 'AQID'
}))

const UPLOAD_URL = 'https://github.com/user-attachments/assets/ok.png'
const ADDRESS = {
  runtime: { kind: 'environment' as const, environmentId: 'env-1' },
  target: { kind: 'repo' as const, repo: 'acme/web', source: 'issue' as const }
}

function pngFile(name = 'a.png'): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' })
}

function mockSuccessfulUploadCalls(): void {
  callRuntimeRpc.mockImplementation(async (_runtime: unknown, method: string) => {
    if (method === 'status.get') {
      return { capabilities: [GITHUB_IMAGE_ATTACHMENT_CAPABILITY] }
    }
    if (method === 'clipboard.startImageUpload') {
      return { uploadId: 'upload-1' }
    }
    if (method === 'clipboard.appendImageUploadChunk') {
      return {}
    }
    if (method === 'github.uploadAttachment') {
      return { url: UPLOAD_URL }
    }
    return {}
  })
}

describe('captureGitHubImageUpload capability probe caching', () => {
  beforeEach(() => {
    callRuntimeRpc.mockReset()
  })

  it('evicts a rejected status.get probe so the next image retries', async () => {
    let statusCalls = 0
    callRuntimeRpc.mockImplementation(async (_runtime: unknown, method: string) => {
      if (method === 'status.get') {
        statusCalls += 1
        if (statusCalls === 1) {
          throw new Error('transient reconnect')
        }
        return { capabilities: [GITHUB_IMAGE_ATTACHMENT_CAPABILITY] }
      }
      if (method === 'clipboard.startImageUpload') {
        return { uploadId: 'upload-1' }
      }
      if (method === 'clipboard.appendImageUploadChunk') {
        return {}
      }
      if (method === 'github.uploadAttachment') {
        return { url: UPLOAD_URL }
      }
      return {}
    })

    const upload = captureGitHubImageUpload(ADDRESS)

    await expect(upload(pngFile('first.png'))).rejects.toThrow('transient reconnect')
    await expect(upload(pngFile('second.png'))).resolves.toBe(UPLOAD_URL)
    expect(statusCalls).toBe(2)
  })

  it('reuses a successful status.get probe across uploads in the same batch', async () => {
    mockSuccessfulUploadCalls()
    const upload = captureGitHubImageUpload(ADDRESS)

    await expect(upload(pngFile('first.png'))).resolves.toBe(UPLOAD_URL)
    await expect(upload(pngFile('second.png'))).resolves.toBe(UPLOAD_URL)

    const statusCalls = callRuntimeRpc.mock.calls.filter((call) => call[1] === 'status.get')
    expect(statusCalls).toHaveLength(1)
  })
})
