import { afterEach, describe, expect, it } from 'vitest'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import { isEditableMobileFilePreview } from './mobile-file-preview-editability'
import { loadMobileFilePreview } from './mobile-file-preview-request'
import { clearRecentMobileHtmlPagesForTests } from './mobile-html-chunk-read'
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

// A host whose single read stops at 512 KiB but serves stat + byte ranges, like files.read/readChunk.
function createHtmlRpcClient(bytes: Uint8Array) {
  let activeBytes = bytes
  let mtime = 1000
  const calls: string[] = []
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      calls.push(method)
      if (method === 'files.read') {
        const truncated = activeBytes.byteLength > SINGLE_READ_CAP
        const slice = activeBytes.subarray(0, SINGLE_READ_CAP)
        const content = Buffer.from(slice).toString('utf8')
        return {
          id: 'r',
          ok: true,
          result: { content, truncated, byteLength: slice.byteLength }
        }
      }
      if (method === 'files.stat') {
        return {
          id: 's',
          ok: true,
          result: { size: activeBytes.byteLength, isDirectory: false, mtime, ctime: mtime }
        }
      }
      const { offset = 0, length = 0 } =
        typeof params === 'object' && params !== null && 'offset' in params && 'length' in params
          ? { offset: Number(params.offset), length: Number(params.length) }
          : {}
      const slice = activeBytes.subarray(offset, offset + length)
      const eof = offset + slice.byteLength >= activeBytes.byteLength
      const contentBase64 = Buffer.from(slice).toString('base64')
      return { id: 'c', ok: true, result: { contentBase64, bytesRead: slice.byteLength, eof } }
    }
  }
  return {
    client,
    calls,
    updateFile: (nextBytes: Uint8Array, nextMtime: number) => {
      activeBytes = nextBytes
      mtime = nextMtime
    }
  }
}

describe('large mobile HTML preview', () => {
  afterEach(() => {
    clearRecentMobileHtmlPagesForTests()
  })

  it('reassembles a >512 KiB page split mid-character across chunks, read-only', async () => {
    const { html, bytes } = buildLargeHtmlFixture()
    const { client } = createHtmlRpcClient(bytes)

    const result = await loadMobileFilePreview(client, 'wt-1', 'report.html')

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

  it('validates cached large HTML via stat before files.read on reopen for preview and tab doc (#67980)', async () => {
    const { html, bytes } = buildLargeHtmlFixture()
    const remote = createHtmlRpcClient(bytes)

    const first = await loadMobileFilePreview(remote.client, 'wt-1', 'report.html')
    expect(first.status).toBe('ready')
    expect(remote.calls).toContain('files.read')

    remote.calls.length = 0
    const second = await loadMobileFilePreview(remote.client, 'wt-1', 'report.html')
    expect(second).toEqual(first)
    expect(remote.calls).toEqual(['files.stat'])

    remote.calls.length = 0
    const tabDoc = await resolveMobileFileTabDoc(remote.client, {
      worktreeId: 'wt-1',
      relativePath: 'report.html'
    })
    expect(tabDoc).toEqual({ status: 'ready', kind: 'html', content: html })
    expect(remote.calls).toEqual(['files.stat'])

    // Shrinking below 512 KiB invalidates the cache and falls back to normal editable files.read.
    const smallHtml = '<html><body>small</body></html>'
    remote.updateFile(Buffer.from(smallHtml, 'utf8'), 2000)
    remote.calls.length = 0
    const third = await loadMobileFilePreview(remote.client, 'wt-1', 'report.html')
    expect(third).toEqual({
      status: 'ready',
      kind: 'html',
      content: smallHtml,
      truncated: false,
      byteLength: Buffer.byteLength(smallHtml, 'utf8')
    })
    expect(remote.calls).toEqual(['files.stat', 'files.read'])
  })

  it('skips stat-only read-only reuse if a file shrank below 512 KiB during chunk read', async () => {
    const { bytes } = buildLargeHtmlFixture()
    const shrunkHtml = '<html><body>shrunk</body></html>'
    let activeBytes = bytes
    let mtime = 1000
    let shrank = false
    const calls: string[] = []
    const client: MobileFilePreviewRpcSender = {
      sendRequest: async (method, params): Promise<RpcResponse> => {
        calls.push(method)
        if (method === 'files.read') {
          const truncated = activeBytes.byteLength > SINGLE_READ_CAP
          const slice = activeBytes.subarray(0, SINGLE_READ_CAP)
          const content = Buffer.from(slice).toString('utf8')
          if (!shrank) {
            shrank = true
            activeBytes = Buffer.from(shrunkHtml, 'utf8')
            mtime = 2000
          }
          return {
            id: 'r',
            ok: true,
            result: { content, truncated, byteLength: slice.byteLength }
          }
        }
        if (method === 'files.stat') {
          return {
            id: 's',
            ok: true,
            result: { size: activeBytes.byteLength, isDirectory: false, mtime, ctime: mtime }
          }
        }
        const { offset = 0, length = 0 } =
          typeof params === 'object' && params !== null && 'offset' in params && 'length' in params
            ? { offset: Number(params.offset), length: Number(params.length) }
            : {}
        const slice = activeBytes.subarray(offset, offset + length)
        const eof = offset + slice.byteLength >= activeBytes.byteLength
        const contentBase64 = Buffer.from(slice).toString('base64')
        return { id: 'c', ok: true, result: { contentBase64, bytesRead: slice.byteLength, eof } }
      }
    }

    const first = await loadMobileFilePreview(client, 'wt-1', 'shrunk.html')
    expect(first).toMatchObject({ status: 'ready', kind: 'html', content: shrunkHtml })

    calls.length = 0
    const reopened = await loadMobileFilePreview(client, 'wt-1', 'shrunk.html')
    expect(calls).toEqual(['files.read'])
    expect(reopened).toEqual({
      status: 'ready',
      kind: 'html',
      content: shrunkHtml,
      truncated: false,
      byteLength: Buffer.byteLength(shrunkHtml, 'utf8')
    })
    expect(isEditableMobileFilePreview(reopened)).toBe(true)
  })
})
