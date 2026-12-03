import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readGmail } from './google-gmail-read'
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

it('pages through empty bodies exactly once, including beside split Unicode text', async () => {
  const longText = `x${'😀'.repeat(12_000)}y`
  for (const { prefix, suffix, count } of [
    { prefix: '', suffix: '', count: 40 },
    { prefix: 'start', suffix: longText, count: 42 },
    { prefix: '', suffix: longText, count: 41 }
  ]) {
    const messages = [
      ...(prefix ? [textMessage('start', prefix)] : []),
      ...emptyMessages,
      ...(suffix ? [textMessage('end', suffix)] : [])
    ]
    const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
    const api: GoogleApi = {
      email: 'reader@example.com',
      find: unexpected,
      send: unexpected,
      bytes: unexpected,
      get: async (_service, _url, read) => {
        const thread = read({ id: threadId, messages })
        if (thread === null) {
          throw new Error('Unreadable thread')
        }
        return thread
      }
    }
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
  }
})
