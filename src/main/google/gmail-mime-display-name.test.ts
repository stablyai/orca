import { expect, it } from 'vitest'
import { formatAddress } from './gmail-mime-message'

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
