import { expect, it } from 'vitest'
import { buildMimeMessage, formatAddress } from './gmail-mime-message'
import { GoogleToolError } from './google-api-client'

it('keeps escaped quotes in a quoted display name escaped once', () => {
  expect(formatAddress('"Lee \\"JJ\\" Kim" <jj@x.com>')).toBe('"Lee \\"JJ\\" Kim" <jj@x.com>')
})

it.each([
  ['Bob (Finance) <bob@x.com>', '"Bob (Finance)" <bob@x.com>'],
  ['(Acme) <x@y.com>', '"(Acme)" <x@y.com>'],
  ['Sam (Lee <sam@x.com>', '"Sam (Lee" <sam@x.com>'],
  ['Alice <alice@x.com> (work)', '"Alice" <alice@x.com>'],
  ['alice@x.com (Alice)', 'alice@x.com']
])('formats %s', (entry, expected) => {
  expect(formatAddress(entry)).toBe(expected)
})

it('rejects an address that is only inside a comment', () => {
  expect(() => formatAddress('not-an-address (alice@x.com)')).toThrow("isn't an email address")
})

it('rejects a recipient list inside one entry before it can lose an address in a MIME header', () => {
  for (const header of ['to', 'cc', 'bcc'] as const) {
    expect(() =>
      buildMimeMessage({
        to: [],
        cc: [],
        bcc: [],
        [header]: ['a@example.com, Bob <b@example.com>'],
        subject: 'Synthetic address fixture',
        body: 'No message is sent.',
        attachments: []
      })
    ).toThrow(GoogleToolError)
  }
})
