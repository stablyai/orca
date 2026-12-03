import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import type { Message, Part } from './google-gmail-message'
import { readGmail } from './google-gmail-read'
import { saveGmailDraft } from './google-gmail-write'

it('decodes the declared charset for inline and separately stored MIME text before reading or revising', async () => {
  const examples: { payload: Part; expected: string }[] = [
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=UTF-16' }],
        body: { data: '_v8AYwBhAGYA6Q' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=utf-16' }],
        body: { data: '__5jAGEAZgDpAA' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=UtF-16' }],
        body: { data: 'AGMAYQBmAOk' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=UTF-16BE' }],
        body: { data: 'AGMAYQBmAOk' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=UTF-16LE' }],
        body: { data: 'YwBhAGYA6QA' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain (note; charset=windows-1252 ); charset=utf-8'
          }
        ],
        body: {
          data: 'Y2Fmw6k'
        }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain (outer (inner; charset=windows-1252) tail); charset=utf-8'
          }
        ],
        body: {
          data: 'Y2Fmw6k'
        }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain (escaped \\) ; charset=windows-1252 ); charset=utf-8'
          }
        ],
        body: {
          data: 'Y2Fmw6k'
        }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain; x-note="(literal; charset=windows-1252 )"; charset=utf-8'
          }
        ],
        body: {
          data: 'Y2Fmw6k'
        }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain; charset(note) = iso-8859-1'
          }
        ],
        body: {
          data: 'Y2Fm6Q'
        }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain; charset=iso-8859-1(note; charset=utf-8)'
          }
        ],
        body: {
          data: 'Y2Fm6Q'
        }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'multipart/mixed',
        parts: [
          {
            mimeType: 'text/plain',
            headers: [{ name: 'Content-Type', value: 'text/plain; charset="ISO-8859-1"' }],
            body: { data: 'Y2Fm6Q' }
          },
          { mimeType: 'text/plain', body: { data: '5pel5pys6Kqe' } }
        ]
      },
      expected: 'café\n日本語'
    },
    {
      payload: {
        mimeType: 'text/html',
        headers: [{ name: 'content-type', value: 'text/html; charset=windows-1252' }],
        body: { data: 'PHA-Y2_7dDogNSCAPC9wPg' }
      },
      expected: 'coût: 5 €'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=unknown-charset' }],
        body: { data: 'Y2Fmw6k' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [
          {
            name: 'Content-Type',
            value: 'text/plain; x-note="a; charset=windows-1252 "; charset=utf-8'
          }
        ],
        body: { data: 'Y2Fmw6k' }
      },
      expected: 'café'
    },
    {
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset="iso\\-8859-1"' }],
        body: { data: 'Y2Fm6Q' }
      },
      expected: 'café'
    }
  ]
  for (const { payload, expected } of examples) {
    for (const external of [false, true]) {
      const selected = structuredClone(payload)
      const stored = new Map<string, string>()
      if (external) {
        const moveData = (part: Part) => {
          if (part.body?.data) {
            const id = `text-${stored.size}`
            stored.set(id, part.body.data)
            part.body = { attachmentId: id }
          }
          part.parts?.forEach(moveData)
        }
        moveData(selected)
      }
      selected.headers = [
        ...(selected.headers ?? []),
        { name: 'To', value: 'reader@example.test' },
        { name: 'Subject', value: 'Original title' }
      ]
      const message: Message = {
        id: '1234567890abcdef',
        threadId: 'fedcba0987654321',
        payload: selected
      }
      const checked = <T>(result: T | null): T => {
        if (result === null) {
          throw new Error('Unexpected Gmail response')
        }
        return result
      }
      const uploaded: string[] = []
      const downloads: string[] = []
      const api: GoogleApi = {
        email: 'owner@example.test',
        get: async (_service, address, read) => {
          const id = /\/attachments\/([^/]+)$/.exec(new URL(address).pathname)?.[1]
          if (id) {
            downloads.push(id)
            return checked(read({ data: stored.get(id) }))
          }
          return checked(read(message))
        },
        find: async (_service, _address, read) => checked(read({ id: 'draft1', message })),
        send: async (_service, write, read) => {
          const encoded = /Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]*)/.exec(
            String(write.raw?.body)
          )?.[1]
          if (encoded === undefined) {
            throw new Error('Expected the uploaded RFC 822 body')
          }
          uploaded.push(Buffer.from(encoded, 'base64').toString('utf8'))
          return checked(read({ id: 'draft1', message }))
        },
        bytes: async () => {
          throw new Error('Unexpected attachment download')
        }
      }
      const view = await readGmail(api, { ref: `gmail:msg:${message.id}` })
      expect.soft(view.messages[0]?.body).toBe(expected)
      await saveGmailDraft(api, {
        to: [],
        cc: [],
        bcc: [],
        attachments: [],
        draft: 'draft1',
        subject: 'Changed title'
      })
      expect.soft(uploaded).toEqual([expected.replaceAll('\n', '\r\n')])
      expect(downloads).toEqual([...stored.keys(), ...stored.keys()])
    }
  }
})
