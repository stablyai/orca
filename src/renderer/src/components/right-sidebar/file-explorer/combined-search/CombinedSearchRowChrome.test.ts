// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { SearchMatch } from '../../../../../../shared/file-search/code-search-types'
import { compileSearchReplace } from '../content-search/search-replace-text'
import { matchReplacementPreview } from './CombinedSearchRowChrome'

function replaceProps(preserveCase: boolean): Parameters<typeof matchReplacementPreview>[0] {
  return {
    compiled: compileSearchReplace(
      { query: '[Aa]+', caseSensitive: true, wholeWord: false, useRegex: true },
      'dog',
      preserveCase
    ),
    canReplace: true,
    onReplaceFile: () => undefined,
    onReplaceMatch: () => undefined
  }
}

function match(overrides: Partial<SearchMatch>): SearchMatch {
  return { line: 1, column: 1, matchLength: 1, lineContent: 'A', ...overrides }
}

describe('matchReplacementPreview', () => {
  it('omits the preview when the result line clipped the match', () => {
    const clipped = match({
      matchLength: 600,
      lineContent: 'A'.repeat(500),
      displayMatchLength: 500
    })
    expect(matchReplacementPreview(replaceProps(true), clipped)).toBeUndefined()
  })

  it('shows the replacement for an unclipped match', () => {
    expect(matchReplacementPreview(replaceProps(false), match({}))).toBe('dog')
  })
})
