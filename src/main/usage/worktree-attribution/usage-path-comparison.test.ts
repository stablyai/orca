import { describe, expect, it } from 'vitest'
import { defaultUsageProjectLabel, normalizeComparablePath } from './usage-path-comparison'

describe('usage path comparison', () => {
  it('keeps a literal backslash in a POSIX path and project label', () => {
    expect(normalizeComparablePath('/home/u/work\\archive/repo', 'linux')).toBe(
      '/home/u/work\\archive/repo'
    )
    expect(defaultUsageProjectLabel('/home/u/work\\archive/repo')).toBe('work\\archive/repo')
  })

  it('folds separators and case for Windows-spelled paths', () => {
    expect(normalizeComparablePath('C:\\Users\\U\\Repo')).toBe('c:/users/u/repo')
    expect(defaultUsageProjectLabel('C:\\Users\\U\\Repo')).toBe('U/Repo')
  })

  it('folds canonical Unicode spellings on macOS but keeps Linux byte-exact', () => {
    const composed = '/Users/u/caf\u00e9/repo'
    const decomposed = '/Users/u/cafe\u0301/repo'
    expect(normalizeComparablePath(composed, 'darwin')).toBe(
      normalizeComparablePath(decomposed, 'darwin')
    )
    expect(normalizeComparablePath(composed, 'linux')).toBe(composed)
    expect(normalizeComparablePath(decomposed, 'linux')).toBe(decomposed)
  })
})
