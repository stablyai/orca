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
const emptyDraft: MimeDraft = { ...draft, to: [] }

const headerBlock = (message: string): string => message.slice(0, message.indexOf('\r\n\r\n'))
const unfolded = (headers: string): string => headers.replace(/\r\n(?=[ \t])/g, '')
const maxLineBytes = (headers: string): number =>
  Math.max(...headers.split('\r\n').map((line) => Buffer.byteLength(line)))

function expectHeaderValues(headers: string, expected: string): void {
  expect(unfolded(headers)).toBe(
    `${expected}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64`
  )
}

it('keeps encoded message headers within the RFC 2047 physical-line limit', () => {
  const subject = '项目进度更新 😀 '.repeat(30).trim()
  const displayName = '国际合作团队 😀 '.repeat(8).trim()
  const headers = headerBlock(
    buildMimeMessage({
      ...draft,
      to: [`${displayName} <recipient@example.com>`],
      subject
    })
  )
  // RFC 2047 section 2 limits lines containing encoded words to 76 characters.
  expect(maxLineBytes(headers)).toBeLessThanOrEqual(76)
  const unfoldedHeaders = unfolded(headers)
  for (const [header, expected] of [
    ['Subject', subject],
    ['To', displayName]
  ]) {
    const value = unfoldedHeaders.split('\r\n').find((line) => line.startsWith(`${header}:`)) ?? ''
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
  expect(unfoldedHeaders).toContain(' <recipient@example.com>\r\nSubject:')
})

it('folds recipient and threading lists without changing whitespace or header boundaries', () => {
  const recipients = Array.from({ length: 40 }, (_, index) => `person-${index}@example.com`)
  const references = Array.from(
    { length: 40 },
    (_, index) => `<message-${index}@example.com>`
  ).join(' \t')
  const headers = headerBlock(
    buildMimeMessage({
      ...draft,
      to: recipients,
      cc: ['"A long display name with two  spaces and a \\\\ slash" <cc@example.com>'],
      bcc: ['hidden@example.com'],
      subject: 'Status\r\nBcc: injected@example.com',
      inReplyTo: '<parent@example.com>',
      references
    })
  )
  expect(maxLineBytes(headers)).toBeLessThanOrEqual(76)
  const unfoldedHeaders = unfolded(headers)
  expect(unfoldedHeaders).toContain(`To: ${recipients.join(', ')}\r\n`)
  expect(unfoldedHeaders).toContain(
    'Cc: "A long display name with two  spaces and a \\\\ slash" <cc@example.com>\r\n'
  )
  expect(unfoldedHeaders).toContain('Subject: Status Bcc: injected@example.com\r\n')
  expect(unfoldedHeaders).toContain('In-Reply-To: <parent@example.com>\r\n')
  expect(unfoldedHeaders).toContain(`References: ${references}\r\n`)
  expect(unfoldedHeaders.split('\r\n').filter((line) => line.startsWith('Bcc:'))).toEqual([
    'Bcc: hidden@example.com'
  ])
  expect(buildMimeMessage(draft)).toContain('To: recipient@example.com\r\nSubject: \r\n')
})

it('leaves a header whose value is one over-long token as is', () => {
  const token = `<${'x'.repeat(200)}@example.com>`
  const headers = headerBlock(
    buildMimeMessage({
      ...draft,
      subject: 'y'.repeat(200),
      inReplyTo: token,
      references: `<short@example.com> ${token}`
    })
  ).split('\r\n')
  expect(headers).toContain(`Subject: ${'y'.repeat(200)}`)
  expect(headers).toContain(`In-Reply-To: ${token}`)
  expect(headers).toContain(`References: <short@example.com> ${token}`)
})

it('folds a recipient list of over-wide addresses under the 998-byte limit', () => {
  // 99 bytes each: 64-byte local part + "@" + 30-byte domain + ".com".
  const address = `${'a'.repeat(64)}@${'b'.repeat(30)}.com`
  const recipients = Array<string>(12).fill(address)
  const headers = headerBlock(buildMimeMessage({ ...emptyDraft, to: recipients }))
  expect(maxLineBytes(headers)).toBeLessThanOrEqual(998)
  expectHeaderValues(headers, `To: ${recipients.join(', ')}\r\nSubject: \r\nMIME-Version: 1.0`)
})

it.each([
  { idBytes: 986, max: 998, separate: false },
  { idBytes: 987, max: 988, separate: true }
])('handles a $idBytes-byte message id at $max bytes', ({ idBytes, max, separate }) => {
  const id = `<${'x'.repeat(idBytes - 8)}@e.com>`
  const headers = headerBlock(buildMimeMessage({ ...emptyDraft, references: id }))
  expect(maxLineBytes(headers)).toBe(max)
  expect(headers.split('\r\n')).toContain(separate ? ` ${id}` : `References: ${id}`)
  expectHeaderValues(headers, `Subject: \r\nReferences: ${id}\r\nMIME-Version: 1.0`)
})
