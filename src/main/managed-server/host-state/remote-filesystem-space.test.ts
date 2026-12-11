import { expect, it } from 'vitest'
import { formatKb } from './remote-filesystem-space'

it('carries a size that rounds up to 1024.0 MB into GB', () => {
  expect(formatKb(1_048_570)).toBe('1.0 GB')
  expect(formatKb(1_048_500)).toBe('1023.9 MB')
})
