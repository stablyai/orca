import { expect, it } from 'vitest'
import { buildMimeMessage, type MimeDraft } from './gmail-mime-message'

const draft: MimeDraft = {
  to: ['recipient@example.com'],
  cc: [],
  bcc: [],
  subject: '',
  body: 'Body',
  attachments: []
}

it('keeps encoded message headers within the RFC 2047 physical-line limit', () => {
  const subject = '项目进度更新 😀 '.repeat(30).trim()
  const displayName = '国际合作团队 😀 '.repeat(8).trim()
  const message = buildMimeMessage({
    ...draft,
    to: [`${displayName} <recipient@example.com>`],
    subject
  })
  const headers = message.slice(0, message.indexOf('\r\n\r\n'))
  // RFC 2047 section 2 limits lines containing encoded words to 76 characters.
  expect(
    Math.max(...headers.split('\r\n').map((line) => Buffer.byteLength(line)))
  ).toBeLessThanOrEqual(76)
  const unfolded = headers.replace(/\r\n(?=[ \t])/g, '')
  for (const [header, expected] of [
    ['Subject', subject],
    ['To', displayName]
  ]) {
    const value = unfolded.split('\r\n').find((line) => line.startsWith(`${header}:`)) ?? ''
    const words = [...value.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)]
    expect(words.length).toBeGreaterThan(1)
    expect(words.every(([word]) => word.length <= 75)).toBe(true)
    const text = words
      .map(([, bytes]) =>
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bytes!, 'base64'))
      )
      .join('')
    expect(text).toBe(expected)
  }
  expect(unfolded).toContain(' <recipient@example.com>\r\nSubject:')
})

it('folds recipient and threading lists without changing whitespace or header boundaries', () => {
  const recipients = Array.from({ length: 40 }, (_, index) => `person-${index}@example.com`)
  const references = Array.from(
    { length: 40 },
    (_, index) => `<message-${index}@example.com>`
  ).join(' \t')
  const message = buildMimeMessage({
    ...draft,
    to: recipients,
    cc: ['"A long display name with two  spaces and a \\\\ slash" <cc@example.com>'],
    bcc: ['hidden@example.com'],
    subject: 'Status\r\nBcc: injected@example.com',
    inReplyTo: '<parent@example.com>',
    references
  })
  const headers = message.slice(0, message.indexOf('\r\n\r\n'))
  expect(
    Math.max(...headers.split('\r\n').map((line) => Buffer.byteLength(line)))
  ).toBeLessThanOrEqual(76)
  const unfolded = headers.replace(/\r\n(?=[ \t])/g, '')
  expect(unfolded).toContain(`To: ${recipients.join(', ')}\r\n`)
  expect(unfolded).toContain(
    'Cc: "A long display name with two  spaces and a \\\\ slash" <cc@example.com>\r\n'
  )
  expect(unfolded).toContain('Subject: Status Bcc: injected@example.com\r\n')
  expect(unfolded).toContain('In-Reply-To: <parent@example.com>\r\n')
  expect(unfolded).toContain(`References: ${references}\r\n`)
  expect(unfolded.split('\r\n').filter((line) => line.startsWith('Bcc:'))).toEqual([
    'Bcc: hidden@example.com'
  ])
  expect(buildMimeMessage(draft)).toContain('To: recipient@example.com\r\nSubject: \r\n')
})

it('leaves a header whose value is one over-long token as is', () => {
  const token = `<${'x'.repeat(200)}@example.com>`
  const message = buildMimeMessage({
    ...draft,
    subject: 'y'.repeat(200),
    inReplyTo: token,
    references: `<short@example.com> ${token}`
  })
  const headers = message.slice(0, message.indexOf('\r\n\r\n')).split('\r\n')
  expect(headers).toContain(`Subject: ${'y'.repeat(200)}`)
  expect(headers).toContain(`In-Reply-To: ${token}`)
  expect(headers).toContain(`References: <short@example.com> ${token}`)
})
