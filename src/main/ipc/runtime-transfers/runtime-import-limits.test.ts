import { expect, it } from 'vitest'
import { formatByteCeiling } from './runtime-import-limits'

it('carries a size that rounds up to 1024 MB into GB', () => {
  expect(formatByteCeiling(1023.97 * 1024 * 1024)).toBe('1 GB')
  expect(formatByteCeiling(1023.8 * 1024 * 1024)).toBe('1023.8 MB')
  expect(formatByteCeiling(2 * 1024 ** 3 + 1)).toBe('2.1 GB')
})
