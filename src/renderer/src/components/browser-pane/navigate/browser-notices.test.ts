import { describe, expect, it } from 'vitest'
import { formatByteCount } from './browser-notices'

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

describe('formatByteCount', () => {
  it('carries rounding into the next unit and precision', () => {
    expect(formatByteCount(10 * KB - 1)).toBe('10 KB')
    expect(formatByteCount(MB - 1)).toBe('1.0 MB')
    expect(formatByteCount(GB - 100 * KB)).toBe('1.0 GB')
    expect(formatByteCount(1024 * GB - 100 * MB)).toBe('1.0 TB')
  })

  it('keeps sizes that round below 1024 in their unit', () => {
    expect(formatByteCount(1023 * KB)).toBe('1023 KB')
    expect(formatByteCount(1023.4 * MB)).toBe('1023 MB')
    expect(formatByteCount(1536)).toBe('1.5 KB')
    expect(formatByteCount(9.9 * KB)).toBe('9.9 KB')
    expect(formatByteCount(8 * MB)).toBe('8.0 MB')
    expect(formatByteCount(512)).toBe('512 B')
  })
})
