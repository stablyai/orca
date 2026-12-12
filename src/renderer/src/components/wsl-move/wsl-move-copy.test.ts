import { expect, it } from 'vitest'
import { formatWslMoveBytes } from './wsl-move-copy'

it('switches to MB once the rounded KB would read 1024', () => {
  expect(formatWslMoveBytes(1048063)).toBe('1023 KB')
  expect(formatWslMoveBytes(1048064)).toBe('1.0 MB')
  expect(formatWslMoveBytes(1048576)).toBe('1.0 MB')
})
