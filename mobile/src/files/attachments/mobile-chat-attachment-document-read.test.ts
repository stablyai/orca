import { describe, expect, it } from 'vitest'
import type { AttachmentTextRequest } from '../../../../src/shared/attachment-text/attachment-text-source'
import {
  mobileChatAttachmentPreviewKind,
  readMobileChatAttachmentDocument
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

describe('mobileChatAttachmentPreviewKind', () => {
  it.each(['explainer.html', 'report.htm', 'REPORT.HTML'])('routes %s to HTML preview', (name) => {
    expect(mobileChatAttachmentPreviewKind(`/store/u1/${name}`)).toBe('html')
  })

  it.each([
    ['report.html.txt', 'text'],
    ['report', 'text'],
    ['notes.md', 'markdown'],
    ['chart.png', 'image'],
    ['bundle.zip', 'none']
  ])('keeps the existing viewer for %s', (name, kind) => {
    expect(mobileChatAttachmentPreviewKind(name)).toBe(kind)
  })
})

describe('readMobileChatAttachmentDocument', () => {
  it('keeps the original HTML for Source and Copy in a single read', async () => {
    const content = '<!doctype html>\r\n<h1>你好</h1>'
    const { read, requests } = chunkReader(Buffer.from(content))
    expect(await readMobileChatAttachmentDocument(read, '/store/u1/report.html')).toMatchObject({
      content,
      truncated: false
    })
    expect(requests).toHaveLength(1)
  })

  it('stops after the first range when HTML requires paged source', async () => {
    const { read, requests } = chunkReader(Buffer.alloc(DOCUMENT_PREVIEW_CAP + 1, 0x61))
    const result = await readMobileChatAttachmentDocument(read, '/store/u1/report.HTM')
    expect(result.truncated).toBe(true)
    expect(requests).toHaveLength(1)
  })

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

  it('rejects genuine invalid UTF-8 at EOF', async () => {
    const invalidUtf8 = new Uint8Array([0x23, 0x20, 0xe4, 0xb8])
    await expect(
      readMobileChatAttachmentDocument(chunkReader(invalidUtf8).read, '/store/u1/bad.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')
  })

  it('rejects embedded NUL bytes', async () => {
    const withNul = Buffer.from('# doc\0tail', 'utf8')
    await expect(
      readMobileChatAttachmentDocument(chunkReader(withNul).read, '/store/u1/nul.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')
  })

  it('rejects mid-read snapshot changes', async () => {
    const full = Buffer.alloc(DOCUMENT_PREVIEW_CAP, 0x61)
    const changingRead = async (request: AttachmentTextRequest) => {
      const slice = full.subarray(request.offset, request.offset + request.length)
      return {
        snapshot: request.offset === 0 ? SNAPSHOT : 'b'.repeat(64),
        size: full.byteLength,
        contentBase64: slice.toString('base64'),
        bytesRead: slice.byteLength,
        eof: request.offset + slice.byteLength === full.byteLength
      }
    }
    await expect(
      readMobileChatAttachmentDocument(changingRead, '/store/u1/mut.md')
    ).rejects.toThrow('Attachment changed or its reply was incomplete. Close it and try again.')
  })
})
