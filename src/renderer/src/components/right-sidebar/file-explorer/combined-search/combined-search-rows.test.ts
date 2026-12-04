import { describe, expect, it } from 'vitest'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { buildSearchRows } from '../content-search/search-rows'
import {
  createCombinedSearchRows,
  moveActiveCombinedSearchIndex,
  resolveActiveCombinedSearchIndex,
  TEXT_FIRST_ACTIVE_KEY,
  type CombinedSearchRowModel
} from './combined-search-rows'
import { findNameMatches, prepareNameMatchCandidates } from './name-match-results'

const NAMES = Array.from({ length: 7 }, (_, index) => `src/cart/cart${index}.ts`)

function names(limit: number | null) {
  return findNameMatches({
    candidates: prepareNameMatchCandidates(NAMES, '/repo'),
    query: 'cart',
    worktreePath: '/repo',
    displayRootPath: '/repo',
    showDotfiles: true,
    limit
  })
}

function textResult(totalMatches: number, truncated = false): SearchResult {
  return {
    totalMatches,
    truncated,
    files: [
      {
        filePath: '/repo/src/a.ts',
        relativePath: 'src/a.ts',
        matches: [
          { line: 1, column: 1, matchLength: 4, lineContent: 'cart a' },
          { line: 2, column: 1, matchLength: 4, lineContent: 'cart b' }
        ]
      }
    ]
  }
}

const EMPTY_TEXT: SearchResult = { files: [], totalMatches: 0, truncated: false }

function keys(model: CombinedSearchRowModel): string[] {
  return Array.from({ length: model.count }, (_, index) => model.getKey(index))
}

describe('createCombinedSearchRows', () => {
  it('lists capped file names with Show all, then the text section', () => {
    const text = textResult(2)
    const model = createCombinedSearchRows({
      names: names(5),
      textResult: text,
      textRows: buildSearchRows(text, new Set()),
      textPending: false
    })
    expect(keys(model)).toEqual([
      'section:files',
      'name:src/cart/cart0.ts',
      'name:src/cart/cart1.ts',
      'name:src/cart/cart2.ts',
      'name:src/cart/cart3.ts',
      'name:src/cart/cart4.ts',
      'show-all',
      'section:text',
      'file:/repo/src/a.ts',
      'match:/repo/src/a.ts:1:1:0',
      'match:/repo/src/a.ts:2:1:1'
    ])
    expect(model.getRow(0)).toEqual({ type: 'section', section: 'files', count: '7' })
    expect(model.getRow(6)).toEqual({ type: 'show-all', total: 7 })
  })

  it('drops Show all once every name is listed', () => {
    const model = createCombinedSearchRows({
      names: names(null),
      textResult: null,
      textRows: [],
      textPending: false
    })
    expect(keys(model)).not.toContain('show-all')
    expect(model.count).toBe(8)
  })

  it('caps the text count at 1000+ and marks truncated counts', () => {
    const big = textResult(2000, true)
    const capped = createCombinedSearchRows({
      names: null,
      textResult: big,
      textRows: buildSearchRows(big, new Set()),
      textPending: false
    })
    expect(capped.getRow(0)).toEqual({ type: 'section', section: 'text', count: '1000+' })
    const truncated = textResult(40, true)
    expect(
      createCombinedSearchRows({
        names: null,
        textResult: truncated,
        textRows: buildSearchRows(truncated, new Set()),
        textPending: false
      }).getRow(0)
    ).toEqual({ type: 'section', section: 'text', count: '40+' })
  })

  it('says No results only when both halves were searched and settled empty', () => {
    const empty = { total: 0, matches: [] }
    const settled = { names: empty, textResult: EMPTY_TEXT, textRows: [] }
    expect(keys(createCombinedSearchRows({ ...settled, textPending: false }))).toEqual([
      'no-results'
    ])
    // Without text intent the text half never ran, so a name miss is no global miss.
    expect(
      keys(
        createCombinedSearchRows({
          ...settled,
          textResult: null,
          textIntent: false,
          canSearchText: true,
          textPending: false
        })
      )
    ).toEqual(['section:files', 'empty:files', 'search-text'])
    expect(createCombinedSearchRows({ ...settled, names: null, textPending: false }).count).toBe(2)
  })
})

describe('combined search text intent rows', () => {
  const settledNames = names(5)

  it('offers Search text after the names while no text was asked for', () => {
    const model = createCombinedSearchRows({
      names: settledNames,
      textIntent: false,
      canSearchText: true,
      textResult: null,
      textRows: [],
      textPending: false
    })
    expect(keys(model).slice(-2)).toEqual(['show-all', 'search-text'])
  })

  it('hides Search text below two characters, leaving only No files', () => {
    expect(
      keys(
        createCombinedSearchRows({
          names: { total: 0, matches: [] },
          textIntent: false,
          canSearchText: false,
          textResult: null,
          textRows: [],
          textPending: false
        })
      )
    ).toEqual(['section:files', 'empty:files'])
  })

  it('swaps Search text for Searching in the same slot, and pending hides earlier rows', () => {
    const base = {
      names: settledNames,
      canSearchText: true,
      textRows: buildSearchRows(textResult(2), new Set()),
      textResult: textResult(2),
      textError: 'old failure'
    }
    const idle = keys(
      createCombinedSearchRows({
        ...base,
        textIntent: false,
        textResult: null,
        textRows: [],
        textError: null,
        textPending: false
      })
    )
    const pending = keys(createCombinedSearchRows({ ...base, textPending: true }))
    expect(pending.indexOf('text-pending')).toBe(idle.indexOf('search-text'))
    expect(pending).not.toContain('error:text')
    expect(pending.some((key) => key.startsWith('file:'))).toBe(false)
  })

  it('says No matches under names when the asked-for text search found nothing', () => {
    const model = createCombinedSearchRows({
      names: settledNames,
      canSearchText: true,
      textResult: EMPTY_TEXT,
      textRows: [],
      textPending: false
    })
    expect(keys(model).slice(-2)).toEqual(['section:text', 'empty:text'])
    expect(keys(model)).not.toContain('search-text')
  })

  it('offers a retry after a failure or a cut-short scan, never after a notice', () => {
    const shared = { names: settledNames, canSearchText: true, textRows: [], textPending: false }
    expect(
      keys(createCombinedSearchRows({ ...shared, textResult: null, textError: 'timed out' })).slice(
        -2
      )
    ).toEqual(['error:text', 'search-text'])
    expect(
      keys(
        createCombinedSearchRows({
          ...shared,
          textResult: { files: [], totalMatches: 0, truncated: true }
        })
      ).slice(-2)
    ).toEqual(['refine:text', 'search-text'])
    expect(
      keys(createCombinedSearchRows({ ...shared, textResult: null, textNotice: 'too long' }))
    ).not.toContain('search-text')
  })

  it('describes no skipped name query as a miss', () => {
    const model = createCombinedSearchRows({
      names: { total: 0, matches: [] },
      nameQuerySkipped: true,
      canSearchText: true,
      textResult: EMPTY_TEXT,
      textRows: [],
      textPending: false
    })
    expect(keys(model)).toEqual(['section:text', 'empty:text'])
  })
})

describe('combined search keyboard', () => {
  const text = textResult(2)
  const model = createCombinedSearchRows({
    names: names(5),
    textResult: text,
    textRows: buildSearchRows(text, new Set()),
    textPending: false
  })

  it('starts on the first result and keeps a remembered row while it exists', () => {
    expect(resolveActiveCombinedSearchIndex(model, null)).toBe(1)
    expect(resolveActiveCombinedSearchIndex(model, 'file:/repo/src/a.ts')).toBe(8)
    expect(resolveActiveCombinedSearchIndex(model, 'name:gone.ts')).toBe(1)
  })

  it('moves across both sections, skipping headers and stopping at the ends', () => {
    expect(moveActiveCombinedSearchIndex(model, 6, 1)).toBe(8)
    expect(moveActiveCombinedSearchIndex(model, 8, -1)).toBe(6)
    expect(moveActiveCombinedSearchIndex(model, 1, -1)).toBe(1)
    expect(moveActiveCombinedSearchIndex(model, 10, 1)).toBe(10)
  })
})

describe('combined search keyboard with Search text', () => {
  const model = createCombinedSearchRows({
    names: null,
    textIntent: false,
    canSearchText: true,
    textResult: null,
    textRows: [],
    textPending: false
  })

  it('never falls back to Search text while names load, but an explicit highlight stays', () => {
    expect(resolveActiveCombinedSearchIndex(model, null, { namesLoading: true })).toBe(-1)
    expect(resolveActiveCombinedSearchIndex(model, null)).toBe(0)
    expect(resolveActiveCombinedSearchIndex(model, 'search-text', { namesLoading: true })).toBe(0)
  })

  it('follows the text results once Search text started them, else the top name', () => {
    const text = textResult(2)
    const withText = createCombinedSearchRows({
      names: names(5),
      textResult: text,
      textRows: buildSearchRows(text, new Set()),
      textPending: false
    })
    expect(resolveActiveCombinedSearchIndex(withText, TEXT_FIRST_ACTIVE_KEY)).toBe(8)
    const pending = createCombinedSearchRows({
      names: names(5),
      textResult: null,
      textRows: [],
      textPending: true
    })
    expect(resolveActiveCombinedSearchIndex(pending, TEXT_FIRST_ACTIVE_KEY)).toBe(1)
    expect(resolveActiveCombinedSearchIndex(model, TEXT_FIRST_ACTIVE_KEY)).toBe(-1)
  })
})

describe('combined search keyboard after Show all', () => {
  it('resolves the highlighted key without rebuilding every row key per arrow press', () => {
    const count = 2000
    let keyReads = 0
    const matches = Array.from({ length: count }, (_, index) => {
      const relativePath = `src/cart/cart${index}.ts`
      return {
        get relativePath() {
          keyReads += 1
          return relativePath
        },
        name: `cart${index}.ts`,
        dir: 'src/cart',
        ranges: []
      }
    })
    const model = createCombinedSearchRows({
      names: { total: count, matches },
      textResult: null,
      textRows: [],
      textPending: false
    })
    let active = resolveActiveCombinedSearchIndex(model, null)
    for (let press = 0; press < count; press += 1) {
      const next = moveActiveCombinedSearchIndex(model, active, 1)
      active = resolveActiveCombinedSearchIndex(model, model.getKey(next))
      expect(active).toBe(next)
    }
    expect(active).toBe(count)
    // One key per press to remember the row, plus one index build per model; a scan per press is quadratic.
    expect(keyReads).toBeLessThanOrEqual(3 * count)
  })
})
