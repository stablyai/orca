import { describe, expect, it } from 'vitest'
import { normalizeRuntimeRelativePath } from './runtime-relative-paths'

describe('normalizeRuntimeRelativePath', () => {
  it('allows genuinely empty path and normalizes valid relative paths', () => {
    expect(normalizeRuntimeRelativePath('')).toBe('')
    expect(normalizeRuntimeRelativePath('src/index.ts')).toBe('src/index.ts')
    expect(normalizeRuntimeRelativePath('src/dir/')).toBe('src/dir')
  })

  it('allows valid POSIX filenames containing colons when rootPath is POSIX', () => {
    expect(normalizeRuntimeRelativePath('a:b.txt', '/repo')).toBe('a:b.txt')
    expect(() => normalizeRuntimeRelativePath('/', '/repo')).toThrow('invalid_relative_path')
    expect(() => normalizeRuntimeRelativePath('///', '/repo')).toThrow('invalid_relative_path')
    expect(() => normalizeRuntimeRelativePath('foo\0bar', '/repo')).toThrow('invalid_relative_path')
  })

  it.each(['/', '///', '\\', 'C:/', 'C:\\', 'D:///', 'C:secret.txt', 'foo\0bar'])(
    'rejects unsafe path %j instead of collapsing to root or drive prefix',
    (input) => {
      expect(() => normalizeRuntimeRelativePath(input, 'C:\\repo')).toThrow('invalid_relative_path')
    }
  )
})
