import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import type { Message } from './google-gmail-message'
import { saveGmailDraft } from './google-gmail-write'

it('replies and revises drafts with legal address comments without changing recipients', async () => {
  const cases = [
    ['Alice <alice@example.com> (work)', '"Alice" <alice@example.com>'],
    ['alice@example.com (Alice)', 'alice@example.com'],
    ['(work) Alice <alice@example.com>', '"Alice" <alice@example.com>'],
    [String.raw`Alice (team (east\) wing)) <alice@example.com>`, '"Alice" <alice@example.com>'],
    ['"Alice (team)" <alice@example.com> (work)', '"Alice (team)" <alice@example.com>'],
    ['"Alice, team" <alice@example.com> (work)', '"Alice, team" <alice@example.com>'],
    ['Alice <alice@example.com> (ceo@example.net)', '"Alice" <alice@example.com>'],
    ['Alice <alice@example.com> (unfinished', null],
    ['not-an-address (alice@example.com)', null]
  ] as const
  for (const [address, expected] of cases) {
    for (const revise of [false, true]) {
      const message: Message = {
        id: '1234567890abcdef',
        threadId: 'fedcba0987654321',
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: address },
            { name: 'To', value: revise ? address : 'reader@example.com' },
            { name: 'Cc', value: 'Bob <bob@example.net> (team)' },
            { name: 'Subject', value: 'Project update' },
            { name: 'Message-ID', value: '<project@example.com>' }
          ],
          body: { data: Buffer.from('Original message').toString('base64url') }
        }
      }
      const uploaded: { to?: string; cc?: string }[] = []
      const checked = <T>(value: T | null): T => {
        if (value === null) {
          throw new Error('Unexpected Gmail response')
        }
        return value
      }
      const api: GoogleApi = {
        email: 'reader@example.com',
        get: async (_service, _url, read) => checked(read(message)),
        find: async (_service, _url, read) => checked(read({ id: 'draft1', message })),
        bytes: async () => {
          throw new Error('Unexpected attachment download')
        },
        send: async (_service, write, read) => {
          const raw = String(write.raw?.body).replace(/\r\n[ \t]+/g, ' ')
          uploaded.push({
            to: /(?:^|\r\n)To:([^\r\n]*)/.exec(raw)?.[1]?.trim(),
            cc: /(?:^|\r\n)Cc:([^\r\n]*)/.exec(raw)?.[1]?.trim()
          })
          return checked(read({ id: 'draft1', message }))
        }
      }
      const saving = saveGmailDraft(api, {
        to: [],
        cc: [],
        bcc: [],
        attachments: [],
        body: 'Following up',
        ...(revise ? { draft: 'draft1' } : { replyTo: `gmail:msg:${message.id}`, replyAll: true })
      })
      if (expected === null) {
        await expect(saving).rejects.toThrow("isn't an email address")
        expect(uploaded).toEqual([])
        continue
      }
      const view = await saving
      expect(view.account).toBe('reader@example.com')
      expect(uploaded).toEqual([{ to: expected, cc: '"Bob" <bob@example.net>' }])
    }
  }
})
