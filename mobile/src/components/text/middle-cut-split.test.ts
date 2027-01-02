import { afterEach, describe, expect, it, vi } from 'vitest'
import { splitKeepingEdgeSpace, splitMiddleCutFileName } from './middle-cut-split'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('splitMiddleCutFileName', () => {
  it('keeps a space and following combining mark together in the right half', () => {
    expect(splitMiddleCutFileName('abcdefghijklmn \u0301opqrstuvwx')).toEqual([
      'abcdefghijklmn',
      ' \u0301opqrstuvwx'
    ])
    expect(splitMiddleCutFileName('abcdefghijklmno \u0301abcde.txt')).toEqual([
      'abcdefghijklmno',
      ' \u0301abcde.txt'
    ])
    expect(splitMiddleCutFileName('abcdefghijklmn \u{1D165}opqrstuvwx')).toEqual([
      'abcdefghijklmn',
      ' \u{1D165}opqrstuvwx'
    ])
    expect(splitMiddleCutFileName('abcdefghijklmn \u200dopqrstuvwx')).toEqual([
      'abcdefghijklmn',
      ' \u200dopqrstuvwx'
    ])
    expect(splitMiddleCutFileName('abcdefghijklmn \uFE0Fopqrstuvwx')).toEqual([
      'abcdefghijklmn',
      ' \uFE0Fopqrstuvwx'
    ])
  })

  it('moves a standalone plain space at the cut onto the left half as a no-break space', () => {
    expect(splitMiddleCutFileName('abcdefghijklmn opqrstuvwxy')).toEqual([
      'abcdefghijklmn\u00a0',
      'opqrstuvwxy'
    ])
    expect(splitMiddleCutFileName('abcdefghijklmn a\u0301pqrstuvwx')).toEqual([
      'abcdefghijklmn\u00a0',
      'a\u0301pqrstuvwx'
    ])
    expect(splitMiddleCutFileName('abcdefghijklmn  opqrstuvwx')).toEqual([
      'abcdefghijklmn\u00a0',
      ' opqrstuvwx'
    ])
    expect(splitMiddleCutFileName('abcdefghijklm  \u0301opqrstuvwx')).toEqual([
      'abcdefghijklm\u00a0',
      ' \u0301opqrstuvwx'
    ])
    // Myanmar U+102B is General_Category=Mc but GCB=Other, so the preceding space is standalone.
    expect(splitMiddleCutFileName('abcdefghijkl \u102Bopqrstuvwxy')).toEqual([
      'abcdefghijkl\u00a0',
      '\u102Bopqrstuvwxy'
    ])
  })
})

describe('splitKeepingEdgeSpace', () => {
  it('keeps Prepend+space clusters, multi-mark runs, and surrogate pairs intact', () => {
    expect(splitKeepingEdgeSpace('ab\u0600 cd', 3)).toEqual(['ab', '\u0600 cd'])
    expect(splitKeepingEdgeSpace('ab\u0600 cd', 4)).toEqual(['ab\u0600 ', 'cd'])
    expect(splitKeepingEdgeSpace('ab\u{110BD} cd', 4)).toEqual(['ab', '\u{110BD} cd'])
    expect(splitKeepingEdgeSpace('ab\u0600 \u0301cd', 4)).toEqual(['ab', '\u0600 \u0301cd'])
    expect(splitKeepingEdgeSpace('ab\u0600\u0601 \u0301cd', 5)).toEqual([
      'ab',
      '\u0600\u0601 \u0301cd'
    ])
    expect(splitKeepingEdgeSpace('ab \u0301\u0302cd', 4)).toEqual(['ab', ' \u0301\u0302cd'])
    expect(splitKeepingEdgeSpace('ab \u{1D165}\u0301cd', 4)).toEqual(['ab', ' \u{1D165}\u0301cd'])
    expect(splitKeepingEdgeSpace('ab \u{1D165}\u0301cd', 5)).toEqual(['ab', ' \u{1D165}\u0301cd'])
    expect(splitKeepingEdgeSpace('ab \u102Bcd', 2)).toEqual(['ab\u00a0', '\u102Bcd'])
    expect(splitKeepingEdgeSpace('ab \u102Bcd', 3)).toEqual(['ab\u00a0', '\u102Bcd'])
    expect(splitKeepingEdgeSpace('a b c', Number.POSITIVE_INFINITY)).toEqual(['a b c', ''])
  })

  it('keeps space-based combining and Prepend clusters intact when Intl.Segmenter is unavailable', () => {
    vi.stubGlobal('Intl', {})

    // Cut landing directly on the space before combining marks, spacing marks, modifiers, or ZWJ.
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u0301opqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \u0301opqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u{1D165}opqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \u{1D165}opqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u200dopqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \u200dopqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijklmn \uFE0Fopqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \uFE0Fopqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u{1F3FB}opqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \u{1F3FB}opqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u0903opqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \u0903opqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u0E33opqrstuvwx', 14)).toEqual([
      'abcdefghijklmn',
      ' \u0E33opqrstuvwx'
    ])

    // Upstream code-unit fallback cut landing inside a single- or multi-mark space cluster or Prepend cluster.
    expect(splitKeepingEdgeSpace('abcdefghijklmn \u0301opqrstuvwx', 15)).toEqual([
      'abcdefghijklmn',
      ' \u0301opqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('abcdefghijkl \u0301\u0302\u0303opqrstuvwx', 14)).toEqual([
      'abcdefghijkl',
      ' \u0301\u0302\u0303opqrstuvwx'
    ])
    expect(splitKeepingEdgeSpace('ab \u{1D165}\u0301cd', 5)).toEqual(['ab', ' \u{1D165}\u0301cd'])
    expect(splitKeepingEdgeSpace('ab\u0600 cd', 3)).toEqual(['ab', '\u0600 cd'])
    expect(splitKeepingEdgeSpace('ab\u0600 cd', 4)).toEqual(['ab\u0600 ', 'cd'])
    expect(splitKeepingEdgeSpace('ab\u0600 \u0301cd', 4)).toEqual(['ab', '\u0600 \u0301cd'])
    expect(splitKeepingEdgeSpace('a\u0600  \u0301b', 4)).toEqual(['a\u0600 ', ' \u0301b'])

    // Standalone plain space still moves to the left half as U+00A0.
    expect(splitKeepingEdgeSpace('abcdefghijklmn opqrstuvwxy', 14)).toEqual([
      'abcdefghijklmn\u00a0',
      'opqrstuvwxy'
    ])
  })
})
