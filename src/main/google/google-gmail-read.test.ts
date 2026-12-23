import { describe, expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import {
  downloadGmailAttachment,
  GMAIL_CALLS_AT_ONCE,
  readGmail,
  searchGmail
} from './google-gmail-read'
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

  it('reports non-attachment bodyParts in stable order and omits them when absent', async () => {
    const b64 = (text: string) => Buffer.from(text).toString('base64url')
    const api = threadApi([
      textMessage('plain', 'Plain only'),
      {
        id: 'html',
        threadId,
        payload: { mimeType: 'text/html', body: { data: b64('<p>HTML only</p>') } }
      },
      {
        id: 'alt',
        threadId,
        payload: {
          mimeType: 'multipart/mixed',
          parts: [
            {
              mimeType: 'multipart/alternative',
              parts: [
                { mimeType: 'text/html', body: { data: b64('<p>HTML</p>') } },
                { mimeType: 'text/plain', body: { data: b64('Plain') } }
              ]
            },
            {
              partId: '2',
              filename: 'notes.html',
              mimeType: 'text/html',
              body: { data: b64('<p>Attached</p>'), size: 15 }
            }
          ]
        }
      },
      {
        id: 'att-only',
        threadId,
        payload: {
          partId: '0',
          filename: 'readme.txt',
          mimeType: 'text/plain',
          body: { data: b64('Attached plain'), size: 14 }
        }
      }
    ])

    const view = await readGmail(api, { ref: 'gmail:thread:abc123' })
    expect(view.messages.map((message) => [message.ref, message.bodyParts])).toEqual([
      ['gmail:msg:plain', ['text/plain']],
      ['gmail:msg:html', ['text/html']],
      ['gmail:msg:alt', ['text/plain', 'text/html']],
      ['gmail:msg:att-only', undefined]
    ])
  })
})

describe('downloadGmailAttachment', () => {
  it('lists and downloads a message whose top-level part is the attachment', async () => {
    const zip = Buffer.from([80, 75, 3, 4, 0, 255])
    const message: Message = {
      id: 'dmarc1',
      threadId: 'dmarc1',
      payload: {
        partId: '',
        mimeType: 'application/zip',
        filename: 'report.zip',
        body: { attachmentId: 'report', size: zip.length }
      }
    }
    const api = fakeApi((url) =>
      url.includes('/attachments/report') ? { data: zip.toString('base64url') } : message
    )

    const view = await readGmail(api, { ref: 'gmail:msg:dmarc1' })
    const attachments = view.messages[0]?.attachments ?? []
    expect(attachments).toEqual([
      {
        ref: 'gmail:att:dmarc1:top',
        name: 'report.zip',
        type: 'application/zip',
        size: zip.length
      }
    ])
    const got = await downloadGmailAttachment(api, attachments[0]?.ref ?? '')
    expect(Buffer.from(got.data, 'base64')).toEqual(zip)
  })
})

describe('searchGmail', () => {
  const flushTimers = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('keeps starting thread reads while one is slow, within the limit and in order', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `thread${String(index).padStart(2, '0')}`)
    const started: string[] = []
    let inFlight = 0
    let mostInFlight = 0
    let releaseSlow = () => {}
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve
    })
    const api: GoogleApi = {
      ...fakeApi(() => ({ threads: ids.map((id) => ({ id })) })),
      find: async (_service, url, read) => {
        const id = new URL(url).pathname.split('/').at(-1) ?? ''
        started.push(id)
        inFlight += 1
        mostInFlight = Math.max(mostInFlight, inFlight)
        await (id === ids[0] ? slow : flushTimers())
        inFlight -= 1
        return read({ id, messages: [{ ...textMessage(id, ''), threadId: id }] })
      }
    }

    const search = searchGmail(api, { query: 'in:inbox' })
    for (let tick = 0; tick < ids.length && started.length < ids.length; tick += 1) {
      await flushTimers()
    }

    expect(started).toHaveLength(ids.length)
    expect(mostInFlight).toBe(GMAIL_CALLS_AT_ONCE)
    releaseSlow()
    const view = await search
    expect(view.threads.map((thread) => thread.ref)).toEqual(ids.map((id) => `gmail:thread:${id}`))
  })
})
