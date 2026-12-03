import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import type { Message } from './google-gmail-message'
import { saveGmailDraft } from './google-gmail-write'

it('addresses replies to sent alias mail to its original recipients and keeps incoming reply routing', async () => {
  const account = 'reader@example.com'
  for (const from of ['ops@example.com', account, 'external@example.net']) {
    const sent = from !== 'external@example.net'
    for (const replyAll of [false, true]) {
      for (const kind of ['msg', 'thread']) {
        const message: Message = {
          id: '1234567890abcdef',
          threadId: 'fedcba0987654321',
          labelIds: sent ? ['SENT'] : ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: from },
              { name: 'To', value: sent ? `customer@example.net, ${from}` : account },
              {
                name: 'Cc',
                value: sent ? `partner@example.net, ${from}, ${account}` : 'partner@example.net'
              },
              ...(sent ? [] : [{ name: 'Reply-To', value: 'support@example.net' }]),
              { name: 'Subject', value: 'Project update' },
              { name: 'Message-ID', value: '<project@example.net>' }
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
          email: account,
          get: async (_service, url, read) =>
            checked(
              read(
                url.includes('/threads/') ? { id: message.threadId, messages: [message] } : message
              )
            ),
          find: async () => {
            throw new Error('Unexpected draft lookup')
          },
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
        const view = await saveGmailDraft(api, {
          to: [],
          cc: [],
          bcc: [],
          attachments: [],
          body: 'Following up',
          replyAll,
          replyTo: `gmail:${kind}:${kind === 'thread' ? message.threadId : message.id}`
        })
        const recipient = sent ? 'customer@example.net' : 'support@example.net'
        expect(view.account).toBe(account)
        expect(view.to).toEqual([recipient])
        expect(view.cc).toEqual(replyAll ? ['partner@example.net'] : [])
        expect(uploaded).toEqual([
          { to: recipient, cc: replyAll ? 'partner@example.net' : undefined }
        ])
      }
    }
  }
})
