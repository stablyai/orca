import { expect, it } from 'vitest'
import { GmailDraftParams } from '../../shared/rpc-contract/google-write-params'
import type { GoogleApi } from './google-api-client'
import { saveGmailDraft, sendGmailDraft } from './google-gmail-write'

const ACCOUNT = 'owner@example.com'
const ORIGINAL_FROM = '=?UTF-8?B?U3VwcG9ydA==?= <support@example.com>'

/** The Gmail boundary retains uploaded messages; all composition and MIME encoding run unchanged. */
function mailbox() {
  const uploads: string[] = []
  const sent: string[] = []
  const readResponse = <T>(read: (body: unknown) => T | null, body: unknown): T => {
    const value = read(body)
    if (value === null) {
      throw new Error('Unexpected fixture response')
    }
    return value
  }
  const message = {
    id: '0123456789abcdef',
    threadId: 'fedcba9876543210',
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: ORIGINAL_FROM },
        { name: 'To', value: 'reader@example.com' },
        { name: 'Subject', value: 'Status' }
      ],
      body: { data: Buffer.from('Saved body').toString('base64url') }
    }
  }
  const api: GoogleApi = {
    email: ACCOUNT,
    get: async (_service, url, read) => {
      if (!url.includes('/settings/sendAs?')) {
        throw new Error('Unexpected Gmail read')
      }
      return readResponse(read, {
        sendAs: [
          { sendAsEmail: ACCOUNT, isPrimary: true },
          {
            sendAsEmail: 'support@example.com',
            displayName: 'Customer Support',
            verificationStatus: 'accepted'
          },
          { sendAsEmail: 'pending@example.com', verificationStatus: 'pending' }
        ]
      })
    },
    find: async (_service, _url, read) => readResponse(read, { id: 'draft1', message }),
    send: async (_service, write, read) => {
      if (write.url.endsWith('/drafts/send')) {
        sent.push(JSON.stringify(write.json))
        return readResponse(read, { id: message.id, threadId: message.threadId })
      }
      uploads.push(String(write.raw?.body))
      return readResponse(read, { id: 'draft1', message })
    },
    bytes: async () => {
      throw new Error('Unexpected file download')
    }
  }
  return { api, uploads, sent }
}

it.each([
  ['SUPPORT@example.com', '"Customer Support" <support@example.com>'],
  [ACCOUNT, ACCOUNT]
])('writes the verified sender %s through the public draft input', async (from, expected) => {
  const { api, uploads } = mailbox()
  const draft = await saveGmailDraft(
    api,
    GmailDraftParams.parse({
      from,
      to: ['reader@example.com'],
      subject: 'Status',
      body: 'Ready'
    })
  )
  expect(uploads[0]).toContain(`\r\nFrom: ${expected}\r\n`)
  expect(draft.from).toBe(expected)
})

it.each(['missing@example.com', 'pending@example.com'])(
  'leaves Gmail unchanged when %s cannot send as the selected account',
  async (from) => {
    const { api, uploads } = mailbox()
    await expect(
      saveGmailDraft(
        api,
        GmailDraftParams.parse({
          from,
          to: ['reader@example.com'],
          subject: 'Status',
          body: 'Ready'
        })
      )
    ).rejects.toThrow(/not configured|not verified/)
    expect(uploads).toEqual([])
  }
)

it('keeps the saved From when revising and sending a draft without a new sender', async () => {
  const { api, uploads, sent } = mailbox()
  const revised = await saveGmailDraft(
    api,
    GmailDraftParams.parse({
      draft: 'gmail:draft:draft1',
      body: 'Updated body'
    })
  )
  expect(uploads[0]).toContain(`\r\nFrom: ${ORIGINAL_FROM}\r\n`)
  expect(revised.from).toBe(ORIGINAL_FROM)
  const delivered = await sendGmailDraft(api, revised.ref)
  expect(delivered.from).toBe(ORIGINAL_FROM)
  expect(sent).toEqual(['{"id":"draft1"}'])
})
