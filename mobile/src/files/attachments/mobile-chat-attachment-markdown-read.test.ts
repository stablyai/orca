import { describe, expect, it } from 'vitest'
import type { AttachmentTextRequest } from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { readMobileChatAttachmentMarkdown } from './mobile-chat-attachment-markdown-read'

const SNAPSHOT = 'a'.repeat(64)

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
  it('reads a small Markdown attachment in a single range request without a probe', async () => {
    const content = '# Title\n\nSee [guide](docs/guide.md).\n'
    const { read, requests } = chunkReader(Buffer.from(content, 'utf8'))

    const result = await readMobileChatAttachmentMarkdown(read, '/store/u1/doc.md')

    expect(result).toEqual({
      content,
      truncated: false,
      byteLength: Buffer.byteLength(content, 'utf8'),
      loadedBytes: Buffer.byteLength(content, 'utf8')
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toEqual({
      path: '/store/u1/doc.md',
      offset: 0,
      length: MAX_FILE_RANGE_READ_BYTES
    })
  })

  it('pins expectedSnapshot across chunks and trims incomplete trailing UTF-8 on truncation', async () => {
    const prefix = Buffer.alloc(MAX_FILE_RANGE_READ_BYTES, 0x61)
    const tail = Buffer.from('bcde中fg', 'utf8')
    const full = Buffer.concat([prefix, tail])
    const maxBytes = MAX_FILE_RANGE_READ_BYTES + 6 // cuts inside 3-byte '中' (bytes 4..6 of tail)
    const { read, requests } = chunkReader(full)

    const result = await readMobileChatAttachmentMarkdown(
      read,
      '/store/u1/big.md',
      undefined,
      maxBytes
    )

    expect(result.truncated).toBe(true)
    expect(result.byteLength).toBe(full.byteLength)
    expect(result.loadedBytes).toBe(MAX_FILE_RANGE_READ_BYTES + 4)
    expect(result.content.endsWith('aaaabcde')).toBe(true)
    expect(requests).toEqual([
      { path: '/store/u1/big.md', offset: 0, length: MAX_FILE_RANGE_READ_BYTES },
      {
        path: '/store/u1/big.md',
        offset: MAX_FILE_RANGE_READ_BYTES,
        length: 6,
        expectedSnapshot: SNAPSHOT
      }
    ])
  })

  it('rejects genuine invalid UTF-8 at EOF, embedded NUL bytes, and mid-read snapshot changes', async () => {
    const invalidUtf8 = new Uint8Array([0x23, 0x20, 0xe4, 0xb8])
    await expect(
      readMobileChatAttachmentMarkdown(chunkReader(invalidUtf8).read, '/store/u1/bad.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')

    const withNul = Buffer.from('# doc\0tail', 'utf8')
    await expect(
      readMobileChatAttachmentMarkdown(chunkReader(withNul).read, '/store/u1/nul.md')
    ).rejects.toThrow('This file cannot be previewed as text. Save it to open it in another app.')

    const first = Buffer.alloc(MAX_FILE_RANGE_READ_BYTES, 0x61)
    const second = Buffer.from('tail', 'utf8')
    const totalSize = first.byteLength + second.byteLength
    const changingRead = async (request: AttachmentTextRequest) => {
      const slice = request.offset === 0 ? first : second
      return {
        snapshot: request.offset === 0 ? SNAPSHOT : 'b'.repeat(64),
        size: totalSize,
        contentBase64: slice.toString('base64'),
        bytesRead: slice.byteLength,
        eof: request.offset + slice.byteLength === totalSize
      }
    }
    await expect(
      readMobileChatAttachmentMarkdown(changingRead, '/store/u1/mut.md')
    ).rejects.toThrow('Attachment changed or its reply was incomplete. Close it and try again.')
  })
})
