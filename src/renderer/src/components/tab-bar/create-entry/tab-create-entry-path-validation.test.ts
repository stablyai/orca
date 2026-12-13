import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { validateNewTabEntryRelativePath } from './tab-create-entry-path-validation'

const fallbackTranslate: Translate = (_key, fallback) => fallback

describe('validateNewTabEntryRelativePath', () => {
  it('keeps a literal backslash in a POSIX filename', () => {
    expect(validateNewTabEntryRelativePath('notes\\2024.md', 'posix')).toBe('notes\\2024.md')
  })

  it('folds a backslash separator for a Windows or unknown (remote) host', () => {
    expect(validateNewTabEntryRelativePath('notes\\2024.md', 'windows')).toBe('notes/2024.md')
    expect(validateNewTabEntryRelativePath('notes\\2024.md')).toBe('notes/2024.md')
  })

  it('still rejects traversal and empty POSIX segments', () => {
    expect(() => validateNewTabEntryRelativePath('a/../b', 'posix', fallbackTranslate)).toThrow()
    expect(() => validateNewTabEntryRelativePath('a//b', 'posix', fallbackTranslate)).toThrow()
    expect(() =>
      validateNewTabEntryRelativePath('a\\..\\b', 'windows', fallbackTranslate)
    ).toThrow()
    // A literal `..` inside a POSIX filename segment is not traversal.
    expect(validateNewTabEntryRelativePath('a\\..\\b', 'posix')).toBe('a\\..\\b')
  })
})
