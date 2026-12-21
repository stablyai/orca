import { describe, expect, it } from 'vitest'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { openMobileFileMediaRangeSource } from './mobile-file-media-range-source'

function createClient(): MobileFilePreviewRpcSender {
  let chunk = 0
  return {
    sendRequest: async (method): Promise<RpcResponse> => {
      if (method === 'files.stat') {
        return {
          id: 'stat',
          ok: true,
          result: { size: 4, isDirectory: false, mtime: 1, ctime: 1 }
        }
      }
      chunk += 1
      return {
        id: `chunk-${chunk}`,
        ok: true,
        result: {
          contentBase64: Buffer.from(chunk === 1 ? 'ab' : 'cd').toString('base64'),
          bytesRead: 2,
          eof: chunk === 2,
          size: 4,
          mtime: chunk === 1 ? 1 : 2,
          ctime: chunk === 1 ? 1 : 2
        }
      }
    }
  }
}

describe('openMobileFileMediaRangeSource', () => {
  it('rejects a range whose file metadata changed before combining its bytes', async () => {
    const source = await openMobileFileMediaRangeSource(
      createClient(),
      { worktreeId: 'worktree', relativePath: 'video.mp4' },
      new AbortController().signal
    )

    await expect(source.readChunk(0, 4, new AbortController().signal)).rejects.toThrow(
      'File changed during download. Retry the preview'
    )
  })
})
