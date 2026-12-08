import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { saveGmailDraft } from './google-gmail-write'

const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected Gmail operation')
}

function gmail(headers: Record<string, string>) {
  const message = {
    id: '1234567890abcdef',
    threadId: 'fedcba0987654321',
    payload: {
      mimeType: 'text/plain',
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: { data: Buffer.from('Original message').toString('base64url') }
    }
  }
  let uploaded = ''
  const required = <T>(value: T | null): T => {
    if (value === null) {
      throw new Error('Unexpected Gmail response shape')
    }
    return value
  }
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: async (_service, _url, read) => required(read(message)),
    find: async (_service, _url, read) => read({ id: 'draft1', message }),
    send: async (_service, write, read) => {
      uploaded = String(write.raw?.body ?? '')
      return required(read({ id: 'draft1', message }))
    },
    bytes: unexpected
  }
  return { api, uploaded: () => uploaded.replace(/\r\n[ \t]+/g, ' ') }
}

const recipients = { to: [], cc: [], bcc: [], attachments: [] }

it('saves a reply-all with each group mailbox and no empty-group recipients', async () => {
  const { api, uploaded } = gmail({
    From: 'sender@example.net',
    To: 'Team: reader@example.com, "Lee: Ann, Jr;" <ann@example.com>, bob@example.com;, "Solo: X;" <solo@example.com>',
    Cc: 'Undisclosed recipients:;, "Ops;:": carol@example.net;, (comment (nested :;,) text) dave@example.net',
    Subject: 'Project update',
    'Message-ID': '<original@example.net>'
  })

  const saved = await saveGmailDraft(api, {
    ...recipients,
    replyTo: 'gmail:msg:1234567890abcdef',
    replyAll: true,
    body: 'Received'
  })

  expect(saved.to).toEqual(['sender@example.net'])
  expect(saved.cc).toEqual([
    '"Lee: Ann, Jr;" <ann@example.com>',
    'bob@example.com',
    '"Solo: X;" <solo@example.com>',
    'carol@example.net',
    '(comment (nested :;,) text) dave@example.net'
  ])
  expect(uploaded()).toContain(
    'Cc: "Lee: Ann, Jr;" <ann@example.com>, bob@example.com, "Solo: X;" <solo@example.com>, carol@example.net, dave@example.net\r\n'
  )
  expect(uploaded()).toContain('In-Reply-To: <original@example.net>\r\n')
})

it('revises a draft with an empty To group while retaining its real Cc and Bcc mailboxes', async () => {
  const { api, uploaded } = gmail({
    To: 'Undisclosed recipients: (addresses withheld);',
    Cc: 'Team: alice@example.com, bob@example.com;',
    Bcc: 'private@example.net',
    Subject: 'Team notice'
  })

  const saved = await saveGmailDraft(api, {
    ...recipients,
    draft: 'gmail:draft:draft1',
    body: 'Revised notice'
  })

  expect(saved).toMatchObject({
    to: [],
    cc: ['alice@example.com', 'bob@example.com'],
    bcc: ['private@example.net'],
    updated: true
  })
  expect(uploaded()).toContain('Cc: alice@example.com, bob@example.com\r\n')
  expect(uploaded()).toContain('Bcc: private@example.net\r\n')
  expect(uploaded()).not.toContain('\r\nTo:')

  for (const to of [
    'Unclosed: alice@example.com, bob@example.com',
    'Outer: Inner: alice@example.com;',
    'alice@example.com: bob@example.com;',
    'Team: alice@example.com; bob@example.com'
  ]) {
    const malformed = gmail({ To: to })
    await expect(
      saveGmailDraft(malformed.api, { ...recipients, draft: 'gmail:draft:draft1', body: 'Changed' })
    ).rejects.toThrow("isn't an email address")
    expect(malformed.uploaded()).toBe('')
  }
})
