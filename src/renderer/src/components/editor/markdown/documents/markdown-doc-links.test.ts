import { describe, expect, it } from 'vitest'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  formatMarkdownDocLink,
  getMarkdownDocCompletionTarget,
  getMarkdownDocumentIndex,
  resolveMarkdownDocLink,
  splitMarkdownDocLinkText
} from './markdown-doc-links'

function markdownDocument(relativePath: string): MarkdownDocument {
  const basename = relativePath.slice(relativePath.lastIndexOf('/') + 1)
  return {
    filePath: `/repo/${relativePath}`,
    relativePath,
    basename,
    name: basename.slice(0, -'.md'.length)
  }
}

describe('resolveMarkdownDocLink', () => {
  it('keeps a bare hash target as a heading link when a hash filename exists', () => {
    const release = markdownDocument('Release.md')
    const index = getMarkdownDocumentIndex([release, markdownDocument('Release#2.md')])

    expect(resolveMarkdownDocLink('Release#2', index)).toEqual({
      status: 'resolved',
      document: release,
      heading: '2'
    })
  })

  it.each([
    ['Release#2.md', 'Release#2.md', ['Release.md', 'notes/Release#2.md']],
    ['docs[archive]#2026/Guide.md', 'Guide', ['docs.md']],
    ['docs|archive#2026/Guide.md', 'Guide', ['docs.md']],
    ['C#/notes.md', 'notes', ['C.md']]
  ])(
    'round-trips a completion for %s without a heading anchor',
    (relativePath, expectedCompletion, otherPaths) => {
      const selected = markdownDocument(relativePath)
      const index = getMarkdownDocumentIndex([...otherPaths.map(markdownDocument), selected])
      const completion = getMarkdownDocCompletionTarget(selected, selected.name)

      expect(completion).toBe(expectedCompletion)
      expect(splitMarkdownDocLinkText(formatMarkdownDocLink(completion))).toEqual([
        { type: 'docLink', target: completion, label: completion }
      ])
      expect(resolveMarkdownDocLink(completion, index)).toEqual({
        status: 'resolved',
        document: selected,
        heading: null
      })
    }
  )

  it('matches a note across composed and decomposed spellings without merging two files', () => {
    const storedDecomposed = markdownDocument('notes/노트.md'.normalize('NFD'))
    const storedComposed = markdownDocument('메모.md'.normalize('NFC'))
    // Two files on Linux or Windows, where both spellings can exist side by side.
    const cafeComposed = markdownDocument('café.md'.normalize('NFC'))
    const cafeDecomposed = markdownDocument('café.md'.normalize('NFD'))
    const index = getMarkdownDocumentIndex([
      storedDecomposed,
      storedComposed,
      cafeComposed,
      cafeDecomposed
    ])

    expect(resolveMarkdownDocLink('노트'.normalize('NFC'), index)).toEqual({
      status: 'resolved',
      document: storedDecomposed,
      heading: null
    })
    expect(resolveMarkdownDocLink('메모'.normalize('NFD'), index)).toEqual({
      status: 'resolved',
      document: storedComposed,
      heading: null
    })
    expect(resolveMarkdownDocLink('café'.normalize('NFC'), index)).toEqual({
      status: 'resolved',
      document: cafeComposed,
      heading: null
    })
  })
})
