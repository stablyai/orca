import { describe, expect, it } from 'vitest'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  getMarkdownDocCompletionDocuments,
  getMarkdownDocCompletionMatches,
  getMarkdownSourceDocCompletionTarget
} from './markdown-doc-completions'
import { getMarkdownDocumentIndex, resolveMarkdownDocLink } from './markdown-doc-links'

it('keeps a Source completion linked to the selected note when names collide', () => {
  const root = {
    filePath: '/repo/Notes.md',
    relativePath: 'Notes.md',
    basename: 'Notes.md',
    name: 'Notes'
  }
  const nested = {
    ...root,
    filePath: '/repo/project/Notes.md',
    relativePath: 'project/Notes.md'
  }
  const index = getMarkdownDocumentIndex([root, nested])

  const target = getMarkdownSourceDocCompletionTarget(nested, index)
  expect(target).toBe('project/Notes.md')
  expect(resolveMarkdownDocLink(target!, index)).toMatchObject({ document: nested, heading: null })
  expect(getMarkdownSourceDocCompletionTarget(root, index)).toBe('Notes')
})

describe('getMarkdownDocCompletionDocuments', () => {
  it('offers a note stored decomposed for a composed prefix and keeps its stored matches', () => {
    const note: MarkdownDocument = {
      filePath: '/repo/notes/노트.md'.normalize('NFD'),
      relativePath: 'notes/노트.md'.normalize('NFD'),
      basename: '노트.md'.normalize('NFD'),
      name: '노트'.normalize('NFD')
    }
    const cafe: MarkdownDocument = {
      filePath: '/repo/café.md'.normalize('NFD'),
      relativePath: 'café.md'.normalize('NFD'),
      basename: 'café.md'.normalize('NFD'),
      name: 'café'.normalize('NFD')
    }
    const composedCafe: MarkdownDocument = {
      filePath: '/repo/composed/café.md'.normalize('NFC'),
      relativePath: 'composed/café.md'.normalize('NFC'),
      basename: 'café.md'.normalize('NFC'),
      name: 'café'.normalize('NFC')
    }
    const docs = [note, cafe, composedCafe]

    expect(getMarkdownDocCompletionDocuments(docs, '노'.normalize('NFC'))).toEqual([note])
    // The stored spelling still matches its base letters, as before.
    expect(getMarkdownDocCompletionDocuments(docs, 'cafe')).toEqual([cafe])
    // A decomposed query still matches a composed document.
    expect(getMarkdownDocCompletionDocuments(docs, 'café'.normalize('NFD'))).toEqual([
      cafe,
      composedCafe
    ])
    expect(getMarkdownDocCompletionDocuments(docs, '')).toEqual([cafe, composedCafe, note])

    expect(getMarkdownDocCompletionMatches(docs, '')).toEqual([
      expect.objectContaining({
        document: cafe,
        filterText: `${cafe.name} ${'café'.normalize('NFC')}`
      }),
      expect.objectContaining({
        document: composedCafe,
        filterText: composedCafe.name
      }),
      expect.objectContaining({
        document: note,
        filterText: `${note.name} ${'노트'.normalize('NFC')}`
      })
    ])
  })

  it('prefers a POSIX name with a literal backslash over folding it into a slash path', () => {
    const literal: MarkdownDocument = {
      filePath: '/repo/notes\\2024.md',
      relativePath: 'notes\\2024.md',
      basename: 'notes\\2024.md',
      name: 'notes\\2024'
    }
    const slashed: MarkdownDocument = {
      filePath: '/repo/notes/2024.md',
      relativePath: 'notes/2024.md',
      basename: '2024.md',
      name: '2024'
    }

    expect(getMarkdownDocCompletionDocuments([literal, slashed], 'notes\\')).toEqual([literal])
    // A Windows-spelled prefix still finds the slash path when no name contains a backslash.
    expect(getMarkdownDocCompletionDocuments([slashed], 'notes\\')).toEqual([slashed])
  })
})
