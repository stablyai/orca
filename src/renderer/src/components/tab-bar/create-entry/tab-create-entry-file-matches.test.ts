import { describe, expect, it } from 'vitest'
import {
  composeQuickOpenText,
  getPreparedQuickOpenFiles,
  lowerQuickOpenText
} from '../../../../../shared/quick-open/quick-open-path-search'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { classifyTabEntryQuery, getTabEntryOptions } from './tab-create-entry-classifier'
import * as fileMatches from './tab-create-entry-file-matches'
import { findExistingFileMatches } from './tab-create-entry-file-matches'

type OldKeys = {
  oldQueryKey: (query: string) => string
  oldPathKey: (path: string) => string
  oldBasenameKey: (path: string) => string
}

function oldKeys(): OldKeys {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the readonly exports are checked for functions below.
  const impl = fileMatches as unknown as Partial<OldKeys>
  if (!impl.oldQueryKey || !impl.oldPathKey || !impl.oldBasenameKey) {
    throw new Error('old key helpers are missing from tab-create-entry-file-matches')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all three function fields were just checked.
  return impl as OldKeys
}

function matchedPaths(query: string, paths: readonly string[], limit = 4): string[] {
  return findExistingFileMatches(query, getPreparedQuickOpenFiles([...paths]), limit).map(
    (match) => match.relativePath
  )
}

function bothOrders<T>(items: readonly T[]): T[][] {
  return [[...items], items.toReversed()]
}

function expectFirstInBothOrders(
  query: string,
  paths: readonly string[],
  expected: string,
  limit = 4
): void {
  for (const order of bothOrders(paths)) {
    expect(
      matchedPaths(query, order, limit)[0],
      `${JSON.stringify(query)} over ${JSON.stringify(order)}`
    ).toBe(expected)
  }
}

function expectInputOrderPreserved(query: string, paths: readonly string[]): void {
  for (const order of bothOrders(paths)) {
    expect(
      matchedPaths(query, order)[0],
      `${JSON.stringify(query)} over ${JSON.stringify(order)}`
    ).toBe(order[0])
  }
}

function fileList(files: readonly string[]): RuntimeFileListState {
  return { files: [...files], loading: false, loadError: null }
}

describe('old key helpers match the pre-#67761 pipeline', () => {
  it('K1 keeps the ASCII fast path equal to the full NFC-lowercase-NFC pipeline', () => {
    const { oldPathKey } = oldKeys()
    const raw = 'sub/Case.txt'
    expect(oldPathKey(raw)).toBe(composeQuickOpenText(composeQuickOpenText(raw).toLowerCase()))
  })

  it('K2 normalizes Windows backslashes on both query and path sides', () => {
    const { oldQueryKey, oldPathKey } = oldKeys()
    expect(oldPathKey('sub\\ΟΣ.txt')).toBe(oldPathKey('sub/ΟΣ.txt'))
    expect(oldQueryKey('sub\\ος.txt')).toBe(oldQueryKey('sub/ος.txt'))
  })

  it('K3 derives the basename key after path keying', () => {
    const { oldBasenameKey } = oldKeys()
    expect(oldBasenameKey('sub\\\u03bf\u03c2.txt')).toBe('\u03bf\u03c2.txt')
  })

  it('K4 keeps JS final-sigma context in the query key', () => {
    const { oldQueryKey } = oldKeys()
    expect(oldQueryKey('ΟΣ')).toBe('\u03bf\u03c2')
    expect(oldQueryKey('ΟΣ.txt')).toBe('\u03bf\u03c3.txt')
    expect(oldQueryKey('ΟΔΗΓΙΕΣ')).toBe('\u03bf\u03b4\u03b7\u03b3\u03b9\u03b5\u03c2')
    expect(oldQueryKey('ΟΔΗΓΙΕΣ.md')).toBe('\u03bf\u03b4\u03b7\u03b3\u03b9\u03b5\u03c3.md')
  })

  it('K5 composes Greek combining marks before lowercasing on both pipelines', () => {
    const { oldQueryKey, oldPathKey } = oldKeys()
    const cases = [
      ['Ο\u0301Σ', '\u03cc\u03c2'],
      ['Α\u0313\u0301Σ', '\u1f04\u03c2'],
      ['Ι\u0308Σ', '\u03ca\u03c2']
    ] as const
    for (const [input, expected] of cases) {
      expect(oldQueryKey(input), `query ${input}`).toBe(expected)
      expect(oldPathKey(input), `path ${input}`).toBe(expected)
    }
  })

  it('K6 keeps ς/σ distinct before folding so the key cannot be derived from folded text', () => {
    const { oldQueryKey } = oldKeys()
    expect(oldQueryKey('\u03bf\u03c2.txt')).toBe('\u03bf\u03c2.txt')
    expect(oldQueryKey('\u03bf\u03c3.txt')).toBe('\u03bf\u03c3.txt')
    expect(oldQueryKey('\u03bf\u03c2.txt')).not.toBe(oldQueryKey('\u03bf\u03c3.txt'))
    expect(lowerQuickOpenText('\u03bf\u03c2.txt')).toBe(lowerQuickOpenText('\u03bf\u03c3.txt'))
  })
})

describe('exact multi-match ordering recovers the pre-#67761 spelling', () => {
  it('R1 opens each same-dir sigma spelling for its own query', () => {
    const paths = ['same-dir/\u03bf\u03c3.txt', 'same-dir/\u03bf\u03c2.txt']
    expectFirstInBothOrders('\u03bf\u03c2.txt', paths, 'same-dir/\u03bf\u03c2.txt')
    expectFirstInBothOrders('\u03bf\u03c3.txt', paths, 'same-dir/\u03bf\u03c3.txt')
  })

  it('R2 opens each explicit same-dir path for its own query', () => {
    const paths = ['same-dir/\u03bf\u03c3.txt', 'same-dir/\u03bf\u03c2.txt']
    expectFirstInBothOrders('same-dir/\u03bf\u03c2.txt', paths, 'same-dir/\u03bf\u03c2.txt')
    expectFirstInBothOrders('same-dir/\u03bf\u03c3.txt', paths, 'same-dir/\u03bf\u03c3.txt')
  })

  it('R3 cross-directory final-sigma query opens the final-sigma spelling', () => {
    const paths = ['alpha/ΟΣ.txt', 'omega/\u03bf\u03c2.txt', 'zeta/\u03bf\u03c3.txt']
    expectFirstInBothOrders('\u03bf\u03c2.txt', paths, 'omega/\u03bf\u03c2.txt')
  })

  it('R4 promotes the old-key hit before slicing to the limit', () => {
    const paths = ['a/οσ.txt', 'b/οσ.txt', 'c/οσ.txt', 'd/οσ.txt', 'e/ος.txt']
    for (const order of bothOrders(paths)) {
      const result = findExistingFileMatches('ος.txt', getPreparedQuickOpenFiles(order), 4).map(
        (match) => match.relativePath
      )
      expect(result[0], JSON.stringify(order)).toBe('e/ος.txt')
      expect(result).toHaveLength(4)
    }
  })

  it('R5 handles Windows backslash candidates with both slash spellings of the query', () => {
    const paths = ['sub\\ΟΣ.txt', 'sub\\\u03bf\u03c2.txt']
    for (const query of ['sub\\\u03bf\u03c2.txt', 'sub/\u03bf\u03c2.txt']) {
      expectFirstInBothOrders(query, paths, 'sub\\\u03bf\u03c2.txt')
    }
  })

  it('R6 keeps Greek combining marks and sigma context on the right side of the extension', () => {
    const a = 'a/Ο\u0301Σ.txt'
    const b = 'b/\u03cc\u03c2.txt'
    const c = 'c/\u03bf\u03c2.txt'
    const d = 'd/\u03bf\u03c3.txt'
    const paths = [a, b, c, d]
    const cases = [
      ['\u03bf\u0301\u03c2.txt', b],
      ['\u03cc\u03c2.txt', b],
      ['\u03bf\u03c2.txt', c],
      ['\u038c\u03a3.txt', a]
    ] as const
    for (const [query, expected] of cases) {
      expectFirstInBothOrders(query, paths, expected)
    }
  })

  it('R7 uses the sigma shape before and after the extension', () => {
    const paths = ['same-dir/ΟΔΗΓΙΕΣ.md', 'old/οδηγιες.md']
    expectFirstInBothOrders('ΟΔΗΓΙΕΣ.md', paths, 'same-dir/ΟΔΗΓΙΕΣ.md')
    expectFirstInBothOrders('οδηγιες.md', paths, 'old/οδηγιες.md')
  })
})

describe('conservative bucket priority', () => {
  const paths = ['οσ.txt', 'dir/ος.txt']

  it('M1 keeps the cross-bucket exact-path residual (NOT FIXED)', () => {
    expectFirstInBothOrders('ος.txt', paths, 'οσ.txt')
  })

  it('M2 opens the literal regular-sigma root file', () => {
    expectFirstInBothOrders('οσ.txt', paths, 'οσ.txt')
  })

  it('M3 honors the explicit path query', () => {
    expectFirstInBothOrders('dir/ος.txt', paths, 'dir/ος.txt')
  })
})

describe('existing equivalence and non-exact behavior stays unchanged', () => {
  it('preserves input order for case-only equivalents', () => {
    const paths = ['same/Case.txt', 'same/case.txt']
    for (const query of ['Case.txt', 'case.txt', 'CASE.TXT']) {
      expectInputOrderPreserved(query, paths)
    }
  })

  it('preserves input order for NFC/NFD-only equivalents', () => {
    const paths = ['same/caf\u00e9.txt', 'same/cafe\u0301.txt']
    for (const query of ['caf\u00e9.txt', 'cafe\u0301.txt']) {
      expectInputOrderPreserved(query, paths)
    }
  })

  it('preserves input order when both candidates share the old key', () => {
    const paths = ['a/ΟΣ.txt', 'b/οσ.txt']
    for (const query of ['οσ.txt', 'ΟΣ.txt']) {
      expectInputOrderPreserved(query, paths)
    }
  })

  it('keeps single-candidate matching across sigma spellings', () => {
    const paths = ['docs/ΟΔΗΓΙΕΣ.md', 'src/Sigma.ts']
    for (const query of ['ΟΔΗΓΙΕΣ', 'οδηγιες']) {
      expectFirstInBothOrders(query, paths, 'docs/ΟΔΗΓΙΕΣ.md')
    }
  })

  it('keeps the PR #67761 scenario opening its intended file', () => {
    const paths = ['same-dir/ΟΔΗΓΙΕΣ.md', 'src/Sigma.ts']
    for (const query of ['ΟΔΗΓΙΕΣ', 'οδηγιες', 'οδηγιεσ.md', 'ΟΔΗΓΙΕΣ.md']) {
      expectFirstInBothOrders(query, paths, 'same-dir/ΟΔΗΓΙΕΣ.md')
    }
  })

  it('keeps literal-basename and fuzzy ordering', () => {
    const files = [
      'src/alpha-report.ts',
      'src/beta-report.ts',
      'src/report.ts',
      'src/reporting/notes.ts',
      'docs/report.md'
    ]
    const matched = (query: string) =>
      findExistingFileMatches(query, getPreparedQuickOpenFiles(files), 6).map(
        (match) => `${match.matchKind}:${match.relativePath}`
      )
    expect(matched('report')).toEqual([
      'literal-basename:docs/report.md',
      'literal-basename:src/alpha-report.ts',
      'literal-basename:src/beta-report.ts',
      'literal-basename:src/report.ts',
      'fuzzy:src/reporting/notes.ts'
    ])
    expect(matched('report.ts')).toEqual([
      'exact-basename:src/report.ts',
      'fuzzy:src/beta-report.ts',
      'fuzzy:src/alpha-report.ts',
      'fuzzy:src/reporting/notes.ts'
    ])
    expect(matched('rprt')).toEqual([
      'fuzzy:docs/report.md',
      'fuzzy:src/report.ts',
      'fuzzy:src/reporting/notes.ts',
      'fuzzy:src/alpha-report.ts',
      'fuzzy:src/beta-report.ts'
    ])
    expect(matched('zzzz')).toEqual([])
  })

  it('keeps empty, forced-search and new-file classifications', () => {
    const files = fileList(['src/report.ts'])
    expect(classifyTabEntryQuery('', files).kind).toBe('empty')
    expect(classifyTabEntryQuery('?needle', files)).toEqual({
      kind: 'search',
      engine: 'google',
      query: 'needle'
    })
    expect(classifyTabEntryQuery('fresh-file.ts', files)).toEqual({
      kind: 'new-file',
      relativePath: 'fresh-file.ts'
    })
  })

  it('keeps classifyTabEntryQuery equal to the picker first option on every fixture', () => {
    const cases: { query: string; paths: string[]; first: string; matchKind: string }[] = [
      {
        query: '\u03bf\u03c2.txt',
        paths: ['same-dir/\u03bf\u03c3.txt', 'same-dir/\u03bf\u03c2.txt'],
        first: 'same-dir/\u03bf\u03c2.txt',
        matchKind: 'exact-basename'
      },
      {
        query: 'same-dir/\u03bf\u03c2.txt',
        paths: ['same-dir/\u03bf\u03c3.txt', 'same-dir/\u03bf\u03c2.txt'],
        first: 'same-dir/\u03bf\u03c2.txt',
        matchKind: 'exact-path'
      },
      {
        query: '\u03bf\u03c2.txt',
        paths: ['alpha/ΟΣ.txt', 'omega/\u03bf\u03c2.txt', 'zeta/\u03bf\u03c3.txt'],
        first: 'omega/\u03bf\u03c2.txt',
        matchKind: 'exact-basename'
      },
      {
        query: '\u03bf\u03c2.txt',
        paths: ['a/οσ.txt', 'b/οσ.txt', 'c/οσ.txt', 'd/οσ.txt', 'e/ος.txt'],
        first: 'e/ος.txt',
        matchKind: 'exact-basename'
      },
      {
        query: 'sub\\\u03bf\u03c2.txt',
        paths: ['sub\\ΟΣ.txt', 'sub\\\u03bf\u03c2.txt'],
        first: 'sub\\\u03bf\u03c2.txt',
        matchKind: 'exact-path'
      },
      {
        query: '\u03cc\u03c2.txt',
        paths: ['a/Ο\u0301Σ.txt', 'b/\u03cc\u03c2.txt', 'c/\u03bf\u03c2.txt', 'd/\u03bf\u03c3.txt'],
        first: 'b/\u03cc\u03c2.txt',
        matchKind: 'exact-basename'
      },
      {
        query: 'οδηγιες.md',
        paths: ['same-dir/ΟΔΗΓΙΕΣ.md', 'old/οδηγιες.md'],
        first: 'old/οδηγιες.md',
        matchKind: 'exact-basename'
      },
      {
        query: 'ος.txt',
        paths: ['οσ.txt', 'dir/ος.txt'],
        first: 'οσ.txt',
        matchKind: 'exact-path'
      },
      {
        query: 'dir/ος.txt',
        paths: ['οσ.txt', 'dir/ος.txt'],
        first: 'dir/ος.txt',
        matchKind: 'exact-path'
      }
    ]
    for (const { query, paths, first, matchKind } of cases) {
      for (const order of bothOrders(paths)) {
        const list = fileList(order)
        const picker = getTabEntryOptions(query, list, 4)[0]?.classification
        expect(
          classifyTabEntryQuery(query, list),
          `${query} over ${JSON.stringify(order)}`
        ).toEqual({
          kind: 'existing-file',
          matchKind,
          relativePath: first
        })
        expect(picker).toEqual({
          kind: 'existing-file',
          matchKind,
          relativePath: first
        })
      }
    }
  })
})
