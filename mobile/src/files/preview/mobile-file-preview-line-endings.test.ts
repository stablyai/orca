import { describe, expect, it } from 'vitest'
import { MAX_FILE_HIGHLIGHT_CHARS } from '../session-documents/mobile-file-syntax'
import { editorTextOfFileText, fileTextOfEditorText } from './mobile-file-preview-line-endings'
import { createMobileFilePreviewDocument } from './mobile-file-preview-syntax'

describe('file preview line endings', () => {
  it('keeps each file its own ending through a textarea edit', () => {
    const crlf = 'a\r\nb\r\n'
    const lf = 'a\nb\n'
    // The textarea hands back LF only, whatever the file held.
    expect(editorTextOfFileText(crlf)).toBe(lf)
    expect(fileTextOfEditorText(`${lf}c\n`, crlf)).toBe('a\r\nb\r\nc\r\n')
    expect(fileTextOfEditorText(`${lf}c\n`, lf)).toBe('a\nb\nc\n')
    // A mixed file takes its dominant ending, as the desktop editor does.
    expect(fileTextOfEditorText('x\ny\nz', 'p\r\nq\r\nr\ns')).toBe('x\r\ny\r\nz')
    expect(fileTextOfEditorText('x\ny', 'p\nq\nr\r\ns')).toBe('x\ny')
    // A classic-Mac file keeps its lone CR endings.
    expect(editorTextOfFileText('a\rb\r')).toBe('a\nb\n')
    expect(fileTextOfEditorText('a\nb\nc\n', 'a\rb\r')).toBe('a\rb\rc\r')
  })

  it('indexes CRLF, lone CR, LF, trailing newlines, and empty files identically to the editor', () => {
    for (const fileText of ['a\rb\rc', 'a\r\nb\r\nc', 'a\nb\nc']) {
      const doc = createMobileFilePreviewDocument('notes.txt', fileText)
      const lines = Array.from({ length: doc.lineCount }, (_unused, i) => doc.getLine(i).text)
      expect(lines).toEqual(['a', 'b', 'c'])
    }

    const trailing = createMobileFilePreviewDocument('notes.txt', 'a\r\nb\r\n')
    expect(Array.from({ length: trailing.lineCount }, (_u, i) => trailing.getLine(i).text)).toEqual(
      ['a', 'b', '']
    )

    const empty = createMobileFilePreviewDocument('empty.ts', '')
    expect(empty.lineCount).toBe(1)
    expect(empty.highlightable).toBe(false)
    expect(empty.getLine(0).text).toBe('')
  })

  it('starts plain, highlights block comments and long lines on demand, and keeps LRU row identity across a 400-row window', () => {
    const commented = createMobileFilePreviewDocument(
      'example.ts',
      '/*\n\nstill comment\n*/\nconst n = 1'
    )
    expect(commented.lineCount).toBe(5)
    // First paint stays plain until the block is highlighted asynchronously.
    const plainLine0 = commented.getLine(0)
    expect(plainLine0.highlighted).toBe(false)
    expect(plainLine0.segments).toEqual([{ kind: 'plain', text: '/*' }])

    expect(commented.highlightBlock(0)).toBe(true)
    // Cached block repeat is a no-op.
    expect(commented.highlightBlock(0)).toBe(false)
    expect(commented.getLine(0)).not.toBe(plainLine0)
    expect(commented.getLine(0).highlighted).toBe(true)
    expect(commented.getLine(0).segments).toEqual([{ kind: 'comment', text: '/*' }])
    expect(commented.getLine(1).segments).toEqual([{ kind: 'plain', text: '' }])
    expect(commented.getLine(2).segments).toEqual([{ kind: 'comment', text: 'still comment' }])
    expect(commented.getLine(3).segments).toEqual([{ kind: 'comment', text: '*/' }])
    expect(commented.getLine(4).segments.some((segment) => segment.kind === 'keyword')).toBe(true)

    // Tabs snap to 8-column stops and surrogate pairs count as one code point.
    const measured = createMobileFilePreviewDocument('widths.txt', 'a\tb\n😀😀')
    expect(measured.maxColumns).toBe(9)

    // A single line longer than the syntax ceiling keeps highlighted prefix and plain tail intact.
    const longLine = `const s = "${'x'.repeat(MAX_FILE_HIGHLIGHT_CHARS + 32)}"`
    const overCeiling = createMobileFilePreviewDocument('long.ts', longLine)
    expect(overCeiling.highlightBlock(0)).toBe(true)
    expect(overCeiling.getLine(0).text).toBe(longLine)
    expect(overCeiling.getLine(0).segments.some((segment) => segment.kind === 'keyword')).toBe(true)
    expect(
      overCeiling
        .getLine(0)
        .segments.map((segment) => segment.text)
        .join('')
    ).toBe(longLine)

    // Full 512 KiB worst-case newline budget indexes all 524,289 rows and keeps a 400-row window stable without thrashing.
    const dense = createMobileFilePreviewDocument('dense.ts', '\n'.repeat(524_288))
    expect(dense.lineCount).toBe(524_289)
    const firstPass = Array.from({ length: 400 }, (_unused, index) => dense.getLine(index))
    for (let index = 0; index < firstPass.length; index += 1) {
      expect(dense.getLine(index)).toBe(firstPass[index])
    }
    expect(dense.getLine(524_288).newLineNumber).toBe(524_289)
  })
})
