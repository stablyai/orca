import { describe, expect, it } from 'vitest'
import { getMarkdownDocCompletionMatches } from './markdown-doc-completions'
import type { MarkdownDocument } from '#shared/file-listing/file-document'

function documentAt(relativePath: string): MarkdownDocument {
  const basename = relativePath.slice(relativePath.lastIndexOf('/') + 1)
  return {
    filePath: `/root/${relativePath}`,
    relativePath,
    basename,
    name: basename.replace(/\.md$/, '')
  }
}

describe('getMarkdownDocCompletionMatches', () => {
  // Turkish clients pair I with ı and İ with i; the dropdown must not reorder when the OS language changes.
  it('orders Turkish-i names like the pinned en collator regardless of the client locale', () => {
    const matches = getMarkdownDocCompletionMatches(
      ['notes/ı.md', 'notes/i.md', 'notes/İ.md', 'notes/I.md'].map(documentAt),
      ''
    )
    expect(matches.map((match) => match.document.relativePath)).toEqual(
      ['notes/i.md', 'notes/I.md', 'notes/İ.md', 'notes/ı.md'].sort((a, b) =>
        a.localeCompare(b, 'en')
      )
    )
  })
})
