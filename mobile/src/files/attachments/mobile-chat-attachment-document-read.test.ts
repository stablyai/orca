import { describe, expect, it } from 'vitest'
import type { AttachmentTextRequest } from '../../../../src/shared/attachment-text/attachment-text-source'
import {
  readMobileChatAttachmentDocument,
  type AttachmentDocumentLoad
} from './mobile-chat-attachment-document-read'

const SNAPSHOT = 'a'.repeat(64)
const DOCUMENT_PREVIEW_CAP = 512 * 1024

function chunkReader(bytes: Uint8Array, snapshot = SNAPSHOT) {
  const requests: AttachmentTextRequest[] = []
  const read = async (request: AttachmentTextRequest) => {
    requests.push(request)
    const slice = bytes.subarray(request.offset, request.offset + request.length)
    return {
      snapshot,
      size: bytes.byteLength,
      contentBase64: Buffer.from(slice).toString('base64'),
      bytesRead: slice.byteLength,
      eof: request.offset + slice.byteLength === bytes.byteLength
    }
  }
  return { read, requests }
}

describe('readMobileChatAttachmentDocument', () => {
  it('pins expectedSnapshot across chunks and trims incomplete trailing UTF-8 on truncation', async () => {
    const prefix = Buffer.alloc(DOCUMENT_PREVIEW_CAP - 6, 0x61)
    const tail = Buffer.from('bcde中fg', 'utf8')
    const full = Buffer.concat([prefix, tail])
    const { read, requests } = chunkReader(full)

    const result = await readMobileChatAttachmentDocument(read, '/store/u1/big.md')

    expect(result.truncated).toBe(true)
    expect(result.byteLength).toBe(full.byteLength)
    expect(result.loadedBytes).toBe(DOCUMENT_PREVIEW_CAP - 2)
    expect(result.content.endsWith('aaaabcde')).toBe(true)
    expect(requests[1]?.expectedSnapshot).toBe(SNAPSHOT)
  })

  it('reads HTML past the document cap whole and stops after one chunk past the HTML cap', async () => {
    const page = Buffer.from(`<p>${'가'.repeat(300_000)}</p>`)
    const whole = chunkReader(page)
    const result = await readMobileChatAttachmentDocument(whole.read, '/store/u1/big.html')
    expect(result.truncated).toBe(false)
    expect(result.content === page.toString('utf8')).toBe(true)

    const over = chunkReader(Buffer.alloc(10 * 1024 * 1024 + 1, 0x61))
    const cut = await readMobileChatAttachmentDocument(over.read, '/store/u1/huge.html')
    expect(cut.truncated).toBe(true)
    expect(over.requests).toHaveLength(1)
  })

  it('rejects genuine invalid UTF-8 at EOF', async () => {
    const invalidUtf8 = new Uint8Array([0x23, 0x20, 0xe4, 0xb8])
    await expect(
      readMobileChatAttachmentDocument(chunkReader(invalidUtf8).read, '/store/u1/bad.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')
  })

  it('refuses to combine a partial page with a changed file after reconnect', async () => {
    const page = Buffer.alloc(DOCUMENT_PREVIEW_CAP + 1, 0x61)
    const load: AttachmentDocumentLoad = {}
    const first = chunkReader(page)
    const abort = new AbortController()
    const interrupted = readMobileChatAttachmentDocument(
      async (request) => {
        if (request.offset > 0) {
          abort.abort()
        }
        return first.read(request)
      },
      '/store/u1/page.htm',
      abort.signal,
      load
    )
    await expect(interrupted).rejects.toMatchObject({ name: 'AbortError' })

    const replacement = chunkReader(page, 'b'.repeat(64))
    await expect(
      readMobileChatAttachmentDocument(replacement.read, '/store/u1/page.htm', undefined, load)
    ).rejects.toThrow('Attachment changed or its reply was incomplete. Close it and try again.')
    expect(replacement.requests[0]).toMatchObject({ offset: 262144, expectedSnapshot: SNAPSHOT })
  })
})
