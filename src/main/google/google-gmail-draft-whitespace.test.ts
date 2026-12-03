import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { readGmail } from './google-gmail-read'
import type { Message } from './google-gmail-message'
import { saveGmailDraft } from './google-gmail-write'

it('preserves plain-text whitespace when a draft revision does not replace its body', async () => {
  for (const body of [
    '    if ready:\r\n        run()\r\n\r\n',
    '\r\nRésumé — 原文\r\n\r\n',
    '  \t\r\n',
    'Plain text'
  ]) {
    for (const external of [false, true]) {
      const message: Message = {
        id: '1234567890abcdef',
        threadId: 'fedcba0987654321',
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'To', value: 'reader@example.com' },
            { name: 'Subject', value: 'Original title' }
          ],
          body: external
            ? { attachmentId: 'stored-text', size: Buffer.byteLength(body) }
            : { data: Buffer.from(body).toString('base64url') }
        }
      }
      const uploaded: string[] = []
      const downloads: string[] = []
      let failDownload = false
      const checked = <T>(value: T | null): T => {
        if (value === null) {
          throw new Error('Unexpected Gmail response')
        }
        return value
      }
      const api: GoogleApi = {
        email: 'owner@example.com',
        get: async (_service, url, read) => {
          if (url.includes('/attachments/')) {
            downloads.push(url)
            if (failDownload) {
              throw new GoogleToolError('Body temporarily unavailable', 503)
            }
            return checked(read({ data: Buffer.from(body).toString('base64url') }))
          }
          return checked(read(message))
        },
        find: async (_service, _url, read) => checked(read({ id: 'draft1', message })),
        bytes: async () => {
          throw new Error('Unexpected attachment read')
        },
        send: async (_service, write, read) => {
          const encoded = /Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]*)/.exec(
            String(write.raw?.body)
          )?.[1]
          if (encoded === undefined) {
            throw new Error('Expected the uploaded RFC 822 body')
          }
          uploaded.push(Buffer.from(encoded, 'base64').toString('utf8'))
          return checked(read({ id: 'draft1', message }))
        }
      }
      const args = { to: [], cc: [], bcc: [], attachments: [], draft: 'draft1' }
      await saveGmailDraft(api, { ...args, subject: 'Changed title' })
      expect(uploaded).toEqual([body])
      const expectedDownload =
        'https://gmail.googleapis.com/gmail/v1/users/me/messages/1234567890abcdef/attachments/stored-text'
      expect(downloads).toEqual(external ? [expectedDownload] : [])
      await saveGmailDraft(api, { ...args, body: '  Replacement text\r\n' })
      await saveGmailDraft(api, { ...args, body: '' })
      expect(uploaded).toEqual([body, '  Replacement text\r\n', ''])
      expect(downloads).toEqual(external ? [expectedDownload] : [])
      // Reading still presents the existing trimmed text; preservation applies to draft revisions.
      const view = await readGmail(api, { ref: `gmail:msg:${message.id}` })
      expect(view.messages[0]?.body).toBe(body.trim())
      expect(downloads).toEqual(external ? [expectedDownload, expectedDownload] : [])
      if (external) {
        failDownload = true
        await expect(saveGmailDraft(api, { ...args, subject: 'Another title' })).rejects.toThrow(
          'Body temporarily unavailable'
        )
        expect(uploaded).toEqual([body, '  Replacement text\r\n', ''])
      }
    }
  }
})
