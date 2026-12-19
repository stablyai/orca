import { describe, expect, it } from 'vitest'
import { OsOpenedDocumentState, documentPathsFromArguments } from './os-opened-documents'

describe('os-opened-documents case deduplication', () => {
  it('deduplicates Windows paths with different casing across separate capture calls', () => {
    const state = new OsOpenedDocumentState('win32')

    expect(state.capture(['C:\\Docs\\notes.md'])).toBe(true)
    expect(state.capture(['c:\\docs\\NOTES.MD'])).toBe(true)
    expect(state.captureFilePaths(['C:\\DOCS\\Notes.md'])).toBe(true)

    expect(state.consume()).toEqual(['C:\\Docs\\notes.md'])
  })

  it('keeps distinct casing on POSIX platforms across separate capture calls', () => {
    const state = new OsOpenedDocumentState('linux')

    expect(state.capture(['/docs/notes.md'])).toBe(true)
    expect(state.capture(['/docs/NOTES.md'])).toBe(true)

    expect(state.consume()).toEqual(['/docs/notes.md', '/docs/NOTES.md'])
  })

  it('deduplicates Windows paths with different casing within one argv batch', () => {
    expect(
      documentPathsFromArguments(['C:\\Docs\\notes.md', 'c:\\docs\\NOTES.MD'], 'win32')
    ).toEqual(['C:\\Docs\\notes.md'])
  })

  it('negative control: queues distinct Windows documents across capture calls', () => {
    const state = new OsOpenedDocumentState('win32')

    expect(state.capture(['C:\\Docs\\first.md'])).toBe(true)
    expect(state.capture(['C:\\Docs\\second.md'])).toBe(true)

    expect(state.consume()).toEqual(['C:\\Docs\\first.md', 'C:\\Docs\\second.md'])
  })
})
