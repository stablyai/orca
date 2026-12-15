// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { SearchMatch } from '../../../../../../shared/file-search/code-search-types'
import { compileSearchReplace } from '../content-search/search-replace-text'
import { matchReplacementPreview } from './CombinedSearchRowChrome'

function replaceProps(
  preserveCase: boolean
): NonNullable<Parameters<typeof matchReplacementPreview>[0]> {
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

  it('omits a capture-dependent preview when the result line cropped its context', () => {
    const props = {
      ...replaceProps(false),
      compiled: compileSearchReplace(
        {
          query: '(\\bfoo.{497})|(foo.{497})',
          caseSensitive: true,
          wholeWord: false,
          useRegex: true
        },
        '$1',
        false
      )
    }
    const cropped = match({
      column: 601,
      matchLength: 500,
      lineContent: `…foo${'y'.repeat(497)}`,
      displayColumn: 2,
      displayMatchLength: 500
    })
    expect(matchReplacementPreview(props, cropped)).toBeUndefined()
  })

  it('still previews a literal replacement across cropped context', () => {
    const props = {
      ...replaceProps(false),
      compiled: compileSearchReplace(
        { query: 'foo', caseSensitive: true, wholeWord: false, useRegex: false },
        'bar',
        false
      )
    }
    const cropped = match({
      column: 601,
      matchLength: 3,
      lineContent: '…foo…',
      displayColumn: 2,
      displayMatchLength: 3
    })
    expect(matchReplacementPreview(props, cropped)).toBe('bar')
  })
})
