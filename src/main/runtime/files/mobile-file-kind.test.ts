import { describe, expect, it } from 'vitest'
import { isMobileBinaryPath } from './mobile-file-kind'

describe('isMobileBinaryPath', () => {
  it('keeps a literal backslash in a POSIX listing name', () => {
    expect(isMobileBinaryPath('img\\.png')).toBe(true)
  })
})
