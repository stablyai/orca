import { expect, it } from 'vitest'
import { formatAddress } from './gmail-mime-message'

it('keeps escaped quotes in a quoted display name escaped once', () => {
  expect(formatAddress('"Lee \\"JJ\\" Kim" <jj@x.com>')).toBe('"Lee \\"JJ\\" Kim" <jj@x.com>')
})
