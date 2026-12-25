import { describe, expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { downloadGmailAttachment, readGmail } from './google-gmail-read'
import type { Message } from './google-gmail-message'

const threadId = 'abc123'
const emptyMessages: Message[] = Array.from({ length: 40 }, (_, index) => ({
  id: `e${index}`,
  threadId,
  payload: {
    partId: '0',
    mimeType: 'image/png',
    filename: 'image.png',
    body: { data: 'AA', size: 1 }
  }
}))
const textMessage = (id: string, text: string): Message => ({
  id,
  threadId,
  payload: { mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }
})

function fakeApi(respond: (url: string) => unknown): GoogleApi {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  return {
    email: 'reader@example.com',
    find: unexpected,
    send: unexpected,
    bytes: unexpected,
    get: async (_service, url, read) => {
      const value = read(respond(url))
      if (value === null) {
        throw new Error('Unexpected Gmail response shape')
      }
      return value
    }
  }
}

const threadApi = (messages: Message[]): GoogleApi => fakeApi(() => ({ id: threadId, messages }))

describe('readGmail', () => {
  const longText = `x${'😀'.repeat(12_000)}y`

  it.each([
    { shape: 'only empty bodies', prefix: '', suffix: '', count: 40 },
    {
      shape: 'text, empty bodies, split Unicode text',
      prefix: 'start',
      suffix: longText,
      count: 42
    },
    { shape: 'empty bodies, split Unicode text', prefix: '', suffix: longText, count: 41 }
  ])('pages through empty bodies exactly once: $shape', async ({ prefix, suffix, count }) => {
    const api = threadApi([
      ...(prefix ? [textMessage('start', prefix)] : []),
      ...emptyMessages,
      ...(suffix ? [textMessage('end', suffix)] : [])
    ])
    const bodies = new Map<string, string>()
    const attachments: string[] = []
    let offset = 0
    let done = false
    for (let page = 0; page < 60; page++) {
      const view = await readGmail(api, { ref: 'gmail:thread:abc123', offset })
      for (const message of view.messages) {
        expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(message.body)).toBe(false)
        bodies.set(message.ref, (bodies.get(message.ref) ?? '') + message.body)
        attachments.push(...message.attachments.map((attachment) => attachment.ref))
      }
      if (view.nextOffset === undefined) {
        done = true
        break
      }
      expect(view.nextOffset).toBeGreaterThan(offset)
      offset = view.nextOffset
    }
    expect(done).toBe(true)
    expect(bodies.size).toBe(count)
    expect(attachments).toHaveLength(40)
    expect(new Set(attachments).size).toBe(40)
    expect(bodies.get('gmail:msg:start') ?? '').toBe(prefix)
    expect(bodies.get('gmail:msg:end') ?? '').toBe(suffix)
  })
})

describe('downloadGmailAttachment', () => {
  it('downloads an attachment above 2.9 MB up to the 25 MB Gmail cap', async () => {
    const size = 5_500_000
    const pdf = Buffer.from('%PDF-1.7 sample')
    const message: Message = {
      id: 'deck1',
      threadId: 'deck1',
      payload: {
        partId: '',
        mimeType: 'application/pdf',
        filename: 'investor-deck.pdf',
        body: { attachmentId: 'deck', size }
      }
    }
    const api = fakeApi((url) =>
      url.includes('/attachments/deck') ? { data: pdf.toString('base64url') } : message
    )

    const got = await downloadGmailAttachment(api, 'gmail:att:deck1:top')
    expect(got.name).toBe('investor-deck.pdf')
    expect(got.size).toBe(size)
    expect(Buffer.from(got.data, 'base64')).toEqual(pdf)
  })

  it('still refuses an attachment over the 25 MB Gmail cap', async () => {
    const message: Message = {
      id: 'huge1',
      threadId: 'huge1',
      payload: {
        partId: '',
        mimeType: 'application/zip',
        filename: 'huge.zip',
        body: { attachmentId: 'huge', size: 25_000_001 }
      }
    }
    const api = fakeApi(() => message)

    await expect(downloadGmailAttachment(api, 'gmail:att:huge1:top')).rejects.toThrow(
      'huge.zip is larger than 25 MB'
    )
  })
})
