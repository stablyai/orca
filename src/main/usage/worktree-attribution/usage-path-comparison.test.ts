import { describe, expect, it } from 'vitest'
import { defaultUsageProjectLabel, normalizeComparablePath } from './usage-path-comparison'

describe('usage path comparison', () => {
  it('keeps a literal backslash in a POSIX path and project label', () => {
    expect(normalizeComparablePath('/home/u/work\\archive/repo', 'linux')).toBe(
      '/home/u/work\\archive/repo'
    )
    expect(defaultUsageProjectLabel('/home/u/work\\archive/repo')).toBe('work\\archive/repo')
  })

  it('folds composed/decomposed spellings together on macOS only', () => {
    const composed = '/Users/u/caf\u00e9/repo'
    const decomposed = '/Users/u/cafe\u0301/repo'
    expect(normalizeComparablePath(decomposed, 'darwin')).toBe(
      normalizeComparablePath(composed, 'darwin')
    )
    // Linux filesystems are byte-exact, so the spellings stay distinct there.
    expect(normalizeComparablePath(decomposed, 'linux')).toBe(decomposed)
  })

  it('folds separators and case for Windows-spelled paths', () => {
    expect(normalizeComparablePath('C:\\Users\\U\\Repo')).toBe('c:/users/u/repo')
    expect(defaultUsageProjectLabel('C:\\Users\\U\\Repo')).toBe('U/Repo')
  })
})
