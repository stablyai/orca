import { describe, expect, it } from 'vitest'
import type { AttachmentTextRequest } from '../../../../src/shared/attachment-text/attachment-text-source'
import { readMobileChatAttachmentMarkdown } from './mobile-chat-attachment-markdown-read'

const SNAPSHOT = 'a'.repeat(64)
const MARKDOWN_PREVIEW_CAP = 512 * 1024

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

describe('readMobileChatAttachmentMarkdown', () => {
  it('pins expectedSnapshot across chunks and trims incomplete trailing UTF-8 on truncation', async () => {
    const prefix = Buffer.alloc(MARKDOWN_PREVIEW_CAP - 6, 0x61)
    const tail = Buffer.from('bcde中fg', 'utf8')
    const full = Buffer.concat([prefix, tail])
    const { read, requests } = chunkReader(full)

    const result = await readMobileChatAttachmentMarkdown(read, '/store/u1/big.md')

    expect(result.truncated).toBe(true)
    expect(result.byteLength).toBe(full.byteLength)
    expect(result.loadedBytes).toBe(MARKDOWN_PREVIEW_CAP - 2)
    expect(result.content.endsWith('aaaabcde')).toBe(true)
    expect(requests[1]?.expectedSnapshot).toBe(SNAPSHOT)
  })

  it('rejects genuine invalid UTF-8 at EOF', async () => {
    const invalidUtf8 = new Uint8Array([0x23, 0x20, 0xe4, 0xb8])
    await expect(
      readMobileChatAttachmentMarkdown(chunkReader(invalidUtf8).read, '/store/u1/bad.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')
  })

  it('rejects embedded NUL bytes', async () => {
    const withNul = Buffer.from('# doc\0tail', 'utf8')
    await expect(
      readMobileChatAttachmentMarkdown(chunkReader(withNul).read, '/store/u1/nul.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')
  })

  it('rejects mid-read snapshot changes', async () => {
    const full = Buffer.alloc(MARKDOWN_PREVIEW_CAP, 0x61)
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
      readMobileChatAttachmentMarkdown(changingRead, '/store/u1/mut.md')
    ).rejects.toThrow('Attachment changed or its reply was incomplete. Close it and try again.')
  })
})
