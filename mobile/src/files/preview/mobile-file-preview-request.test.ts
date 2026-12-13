import { describe, expect, it } from 'vitest'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import {
  exceedsMobileSingleReadLimit,
  isEditableMobileFilePreview
} from './mobile-file-preview-editability'
import { loadMobileFilePreview } from './mobile-file-preview-request'
import { resolveMobileFileTabDoc } from '../session-documents/mobile-file-tab-doc'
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

function readRangeArgs(params: unknown): { offset?: number; length?: number } {
  if (typeof params !== 'object' || params === null) {
    return {}
  }
  const offset = 'offset' in params && typeof params.offset === 'number' ? params.offset : undefined
  const length = 'length' in params && typeof params.length === 'number' ? params.length : undefined
  return { offset, length }
}

function createHtmlRpcClient(
  bytes: Uint8Array,
  options: {
    hostSupportsChunks?: boolean
    reportedSize?: number
    refuseWorktreeTruncated?: boolean
  } = {}
): MobileFilePreviewRpcSender {
  const hostSupportsChunks = options.hostSupportsChunks ?? true
  const reportedSize = options.reportedSize ?? bytes.byteLength
  const truncatedPrefix = Buffer.from(bytes.subarray(0, SINGLE_READ_CAP)).toString('utf8')

  return {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const args = readRangeArgs(params)
      switch (method) {
        case 'files.read':
          return {
            id: 'r1',
            ok: true,
            result: {
              worktree: 'wt-1',
              relativePath: 'report.html',
              content: truncatedPrefix,
              truncated: options.refuseWorktreeTruncated ?? true,
              byteLength: reportedSize
            }
          }
        case 'files.readTerminalArtifact':
          return {
            id: 'r2',
            ok: false,
            error: { code: 'invalid_params', message: 'file_too_large' }
          }
        case 'files.stat':
        case 'files.statTerminalArtifact':
          if (!hostSupportsChunks) {
            return {
              id: 's0',
              ok: false,
              error: { code: 'method_not_found', message: `Unknown method: ${method}` }
            }
          }
          return {
            id: 's1',
            ok: true,
            result: { size: reportedSize, isDirectory: false, mtime: 1000, ctime: 1000 }
          }
        case 'files.readChunk':
        case 'files.readTerminalArtifactChunk': {
          if (!hostSupportsChunks) {
            return {
              id: 'c0',
              ok: false,
              error: { code: 'method_not_found', message: `Unknown method: ${method}` }
            }
          }
          const offset = args.offset ?? 0
          const length = args.length ?? CHUNK_BYTES
          const slice = bytes.subarray(offset, offset + length)
          return {
            id: 'c1',
            ok: true,
            result: {
              contentBase64: Buffer.from(slice).toString('base64'),
              bytesRead: slice.byteLength,
              eof: offset + slice.byteLength >= bytes.byteLength
            }
          }
        }
        default:
          return {
            id: 'u',
            ok: false,
            error: { code: 'method_not_found', message: `Unknown method: ${method}` }
          }
      }
    }
  }
}

describe('large mobile HTML preview chunked reading', () => {
  it('loads full >512 KiB worktree HTML via chunks and decodes split UTF-8 across boundaries', async () => {
    const { html, bytes } = buildLargeHtmlFixture()
    const client = createHtmlRpcClient(bytes)

    const result = await loadMobileFilePreview(client, 'wt-1', 'report.html')

    expect(result).toEqual({
      status: 'ready',
      kind: 'html',
      content: html,
      truncated: false,
      byteLength: bytes.byteLength
    })
    expect(isEditableMobileFilePreview(result)).toBe(false)
    expect(exceedsMobileSingleReadLimit(html)).toBe(true)
    expect(exceedsMobileSingleReadLimit('a'.repeat(SINGLE_READ_CAP))).toBe(false)
  })

  it('loads full >512 KiB terminal artifact HTML when single-shot read refuses file_too_large', async () => {
    const { html, bytes } = buildLargeHtmlFixture()
    const client = createHtmlRpcClient(bytes)

    const result = await loadMobileFilePreview(client, {
      source: 'terminalArtifact',
      worktreeId: 'wt-1',
      absolutePath: '/tmp/report.html',
      grantId: 'grant-1'
    })

    expect(result).toEqual({
      status: 'ready',
      kind: 'html',
      content: html,
      truncated: false,
      byteLength: bytes.byteLength
    })
  })

  it('falls back to truncated source when host lacks chunk methods or file exceeds 10 MiB cap', async () => {
    const { bytes } = buildLargeHtmlFixture()
    const oldHostClient = createHtmlRpcClient(bytes, { hostSupportsChunks: false })
    const oldHostResult = await loadMobileFilePreview(oldHostClient, 'wt-1', 'report.html')
    expect(oldHostResult.status).toBe('ready')
    if (oldHostResult.status === 'ready' && oldHostResult.kind === 'html') {
      expect(oldHostResult.truncated).toBe(true)
    } else {
      throw new Error('Expected truncated html preview fallback')
    }

    const oversizedClient = createHtmlRpcClient(bytes, { reportedSize: 11 * 1024 * 1024 })
    const oversizedResult = await loadMobileFilePreview(oversizedClient, 'wt-1', 'report.html')
    expect(oversizedResult.status).toBe('ready')
    if (oversizedResult.status === 'ready' && oversizedResult.kind === 'html') {
      expect(oversizedResult.truncated).toBe(true)
    } else {
      throw new Error('Expected truncated html preview fallback')
    }
  })

  it('rejects binary content containing NUL bytes during chunked HTML reads', async () => {
    const binaryBytes = new Uint8Array(SINGLE_READ_CAP + 1024)
    binaryBytes.fill(0x61)
    binaryBytes[128] = 0x00
    const result = await loadMobileFilePreview(
      createHtmlRpcClient(binaryBytes),
      'wt-1',
      'report.html'
    )
    expect(result).toEqual({
      status: 'error',
      message: 'Binary preview unavailable',
      reconnect: false
    })
  })

  it('loads full >512 KiB HTML for session file tabs and avoids rendering truncated HTML on fallback', async () => {
    const { html, bytes } = buildLargeHtmlFixture()
    const fullDoc = await resolveMobileFileTabDoc(createHtmlRpcClient(bytes), {
      worktreeId: 'wt-1',
      relativePath: 'report.html'
    })
    expect(fullDoc).toEqual({
      status: 'ready',
      kind: 'html',
      content: html
    })

    const fallbackDoc = await resolveMobileFileTabDoc(
      createHtmlRpcClient(bytes, { hostSupportsChunks: false }),
      {
        worktreeId: 'wt-1',
        relativePath: 'report.html'
      }
    )
    expect(fallbackDoc).toEqual({
      status: 'ready',
      kind: 'file',
      content: Buffer.from(bytes.subarray(0, SINGLE_READ_CAP)).toString('utf8'),
      truncated: true,
      byteLength: bytes.byteLength
    })
  })
})
