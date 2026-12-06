import { expect, it, vi } from 'vitest'
import { hasMarkdownDefinitionLine } from './markdown-definition-line-scan'

function countClosingBracketSearches(run: () => boolean): { found: boolean; searches: number } {
  const indexOf = vi.spyOn(String.prototype, 'indexOf')
  const found = run()
  const searches = indexOf.mock.calls.filter(([search]) => search === ']').length
  indexOf.mockRestore()
  return { found, searches }
}

// PR #58195: 100 KB of `>[` or `- [` lines rescanned the rest of the document from every line.
it('searches for a closing bracket once across 100 KB of unclosed label lines', () => {
  const unclosedQuotes = '>[\n'.repeat(34_000)
  const unclosedFootnotes = '>[^\n'.repeat(25_000)
  const unclosedItems = '- [a\n'.repeat(20_000)

  expect([
    countClosingBracketSearches(() => hasMarkdownDefinitionLine(unclosedQuotes, 'reference')),
    countClosingBracketSearches(() => hasMarkdownDefinitionLine(unclosedFootnotes, 'footnote')),
    countClosingBracketSearches(() => hasMarkdownDefinitionLine(`${unclosedItems}]`, 'reference')),
    countClosingBracketSearches(() =>
      hasMarkdownDefinitionLine(`${unclosedItems}]: crash on start`, 'reference', true)
    )
  ]).toEqual([
    { found: false, searches: 1 },
    { found: false, searches: 1 },
    { found: false, searches: 1 },
    { found: false, searches: 1 }
  ])
})
