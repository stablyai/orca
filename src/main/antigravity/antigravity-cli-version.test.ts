import { expect, it } from 'vitest'
import { parseAntigravityCliVersion } from './antigravity-cli-version'

it('keeps a wrapper and its update notice from masking an older installed agy', () => {
  const banner = 'Vendor 8.1.3\nagy 2.0.0 is now available'
  expect(parseAntigravityCliVersion(banner, 'agy 1.5.4\r\n')).toBe('1.5.4')
})
