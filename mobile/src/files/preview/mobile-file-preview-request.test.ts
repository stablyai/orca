import { describe, expect, it } from 'vitest'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import { isEditableMobileFilePreview } from './mobile-file-preview-editability'
import { normalizeMobileFilePreviewResult } from './mobile-file-preview-response'
import { loadMobileFilePreview } from './mobile-file-preview-request'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

const CHUNK_BYTES = 384 * 1024
const SINGLE_READ_CAP = 512 * 1024

function buildLargeHtmlFixture(): { html: string; bytes: Uint8Array } {
  const head = '<!doctype html><html><body><p>'
  const tail = '</p><script>window.__ok=true</script></body></html>'
  // Place a 4-byte emoji right across the 384 KiB chunk boundary to cover split UTF-8 sequences.
  const emoji = '🚀'
  const prefix = 'a'.repeat(CHUNK_BYTES - Buffer.byteLength(head, 'utf8') - 2)
  const filler = 'b'.repeat(SINGLE_READ_CAP + 4096 - CHUNK_BYTES)
  const html = `${head}${prefix}${emoji}${filler}${tail}`
  return { html, bytes: Buffer.from(html, 'utf8') }
}

// A host whose single read stops at 512 KiB but serves stat + byte ranges, like files.read/readChunk.
function createHtmlRpcClient(bytes: Uint8Array): MobileFilePreviewRpcSender {
  const stat = { size: bytes.byteLength, isDirectory: false, mtime: 1000, ctime: 1000 }
  return {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      if (method === 'files.read') {
        const content = Buffer.from(bytes.subarray(0, SINGLE_READ_CAP)).toString('utf8')
        return {
          id: 'r',
          ok: true,
          result: { content, truncated: true, byteLength: SINGLE_READ_CAP }
        }
      }
      if (method === 'files.stat') {
        return { id: 's', ok: true, result: stat }
      }
      const { offset = 0, length = 0 } =
        typeof params === 'object' && params !== null && 'offset' in params && 'length' in params
          ? { offset: Number(params.offset), length: Number(params.length) }
          : {}
      const slice = bytes.subarray(offset, offset + length)
      const eof = offset + slice.byteLength >= bytes.byteLength
      const contentBase64 = Buffer.from(slice).toString('base64')
      return { id: 'c', ok: true, result: { contentBase64, bytesRead: slice.byteLength, eof } }
    }
  }
}

describe('large mobile HTML preview', () => {
  it('reassembles a >512 KiB page split mid-character across chunks, read-only', async () => {
    const { html, bytes } = buildLargeHtmlFixture()

    const result = await loadMobileFilePreview(createHtmlRpcClient(bytes), 'wt-1', 'report.html')

    expect(result).toEqual({
      status: 'ready',
      kind: 'html',
      content: html,
      truncated: false,
      byteLength: bytes.byteLength,
      readOnly: true
    })
    expect(isEditableMobileFilePreview(result)).toBe(false)
  })

  it('shows decoded legacy text read-only instead of offering an unconverted save', () => {
    const preview = normalizeMobileFilePreviewResult('legacy.c', {
      content: '// 中文注释\n',
      truncated: false,
      byteLength: 16,
      decodedLegacy: true
    })

    expect(preview).toMatchObject({ status: 'ready', decodedLegacy: true })
    expect(isEditableMobileFilePreview(preview)).toBe(false)
  })
})
