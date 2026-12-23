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

  it('resolves a POSIX note name with a literal backslash instead of the slash path', () => {
    const literal = markdownDocument('notes\\2024.md')
    const slashed = markdownDocument('notes/2024.md')
    const index = getMarkdownDocumentIndex([literal, slashed])

    expect(resolveMarkdownDocLink('notes\\2024.md', index)).toEqual({
      status: 'resolved',
      document: literal,
      heading: null
    })
    expect(resolveMarkdownDocLink('notes\\2024', index)).toEqual({
      status: 'resolved',
      document: literal,
      heading: null
    })
    expect(resolveMarkdownDocLink('notes/2024.md', index)).toEqual({
      status: 'resolved',
      document: slashed,
      heading: null
    })
  })

  it('still reads a typed backslash as a separator when no POSIX name contains one', () => {
    const slashed = markdownDocument('notes/2024.md')
    const index = getMarkdownDocumentIndex([slashed])

    expect(resolveMarkdownDocLink('notes\\2024.md', index)).toEqual({
      status: 'resolved',
      document: slashed,
      heading: null
    })
    expect(resolveMarkdownDocLink('notes\\2024.md#intro', index)).toEqual({
      status: 'resolved',
      document: slashed,
      heading: 'intro'
    })
  })

  it('strips a Windows-style dot prefix before reading backslashes as separators', () => {
    const slashed = markdownDocument('notes/2024.md')
    const index = getMarkdownDocumentIndex([slashed])

    for (const target of ['.\\notes\\2024.md', '.\\notes\\2024', '.\\.\\notes\\2024.md']) {
      expect(resolveMarkdownDocLink(target, index)).toEqual({
        status: 'resolved',
        document: slashed,
        heading: null
      })
    }
  })

  it('opens a POSIX hash-qualified name with a literal backslash over its slash sibling', () => {
    const literal = markdownDocument('notes\\2024#x.md')
    const slashed = markdownDocument('notes/2024#x.md')
    const index = getMarkdownDocumentIndex([literal, slashed])

    expect(resolveMarkdownDocLink('notes\\2024#x.md', index)).toEqual({
      status: 'resolved',
      document: literal,
      heading: null
    })
    expect(resolveMarkdownDocLink('notes/2024#x.md', index)).toEqual({
      status: 'resolved',
      document: slashed,
      heading: null
    })
    expect(resolveMarkdownDocLink('notes\\2024#x.md', getMarkdownDocumentIndex([slashed]))).toEqual(
      { status: 'resolved', document: slashed, heading: null }
    )
  })
})

describe('splitMarkdownDocLinkText', () => {
  it('preserves valid doc links after an unclosed or invalid opener without fragmenting text', () => {
    expect(splitMarkdownDocLinkText('See [[draft and [[guide]]')).toEqual([
      { type: 'text', value: 'See [[draft and ' },
      { type: 'docLink', target: 'guide', label: 'guide' }
    ])
    expect(splitMarkdownDocLinkText('[[[guide]]]')).toEqual([
      { type: 'text', value: '[' },
      { type: 'docLink', target: 'guide', label: 'guide' },
      { type: 'text', value: ']' }
    ])
    expect(splitMarkdownDocLinkText('a[[0] + [[guide]]')).toEqual([
      { type: 'text', value: 'a[[0] + ' },
      { type: 'docLink', target: 'guide', label: 'guide' }
    ])
    expect(splitMarkdownDocLinkText('[[a|]] and [[guide]]')).toEqual([
      { type: 'text', value: '[[a|]] and ' },
      { type: 'docLink', target: 'guide', label: 'guide' }
    ])
  })

  it('keeps unclosed or invalid brackets as a single text part', () => {
    expect(splitMarkdownDocLinkText('[[unclosed')).toEqual([{ type: 'text', value: '[[unclosed' }])
    expect(splitMarkdownDocLinkText('[[]]')).toEqual([{ type: 'text', value: '[[]]' }])
  })

  it('handles many repeated openers before a closer in linear time', () => {
    expect(splitMarkdownDocLinkText(`${'[['.repeat(2000)}]]`)).toEqual([
      { type: 'text', value: `${'[['.repeat(2000)}]]` }
    ])
    expect(splitMarkdownDocLinkText(`${'[['.repeat(2000)}guide]]`)).toEqual([
      { type: 'text', value: '[['.repeat(1999) },
      { type: 'docLink', target: 'guide', label: 'guide' }
    ])
  })
})
