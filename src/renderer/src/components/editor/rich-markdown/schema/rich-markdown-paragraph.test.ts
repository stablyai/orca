import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { commitRichMarkdownSerialization } from '../document/rich-markdown-serialization-commit'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { normalizeEmptyListItems } from './rich-markdown-normalize'

function withEditor<T>(source: string, run: (editor: Editor) => T): T {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec, hidesIndentation: true }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  try {
    return run(editor)
  } finally {
    editor.destroy()
  }
}

function roundTrip(markdown: string): string {
  return withEditor(markdown, (editor) => editor.getMarkdown())
}

function readDocJson(markdown: string) {
  return withEditor(markdown, (editor) => editor.getJSON())
}

function secondParagraphStart(editor: Editor): number {
  let seen = 0
  let start = -1
  editor.state.doc.descendants((node, offset) => {
    if (start === -1 && node.isTextblock) {
      if (seen === 1) {
        start = offset + 1
      }
      seen += 1
    }
    return start === -1
  })
  return start
}

const ESCAPED_BLOCK_MARKERS = [
  '\\- not a bullet here',
  '\\- [not a link]',
  '\\+ not a bullet here',
  '\\-',
  '\\+',
  '\\# not a heading',
  '\\#\u00a0not a heading',
  '\\## not a heading',
  '\\#',
  '1\\. not a list',
  '1\\.\u00a0not a list',
  '1\\) not a list',
  '12\\. not a list',
  '1234567890\\. not a list',
  '1\\.',
  '\\---',
  '\\-- -',
  '  \\- indented dash',
  '\\---  \nnext',
  'a  \n\\- b',
  'a\n\\- b',
  'a\n1\\. b',
  'a\n\\-',
  'a  \n\\===  \nb',
  'a | b\n\\--- | ---',
  'a\n\\| --- |',
  'a\n\\`\\`\\`',
  'a  \n\\~\\~\\~'
]

const UNESCAPED_CONTROLS: [string, string][] = [
  ['-x and +y and #z', '-x and +y and #z'],
  ['1.5 and 2)x and a---b', '1.5 and 2)x and a---b'],
  ['a\n2. b\n+', 'a\n2. b\n+'],
  ['| a |\n| --- |\n| - x |', '\n| a   |\n| --- |\n| - x |\n']
]

describe('RichMarkdownParagraph block-marker escaping', () => {
  it('preserves escaped block markers across round-trip and type-then-delete saves', () => {
    for (const marker of ESCAPED_BLOCK_MARKERS) {
      const source = `Intro\n\n${marker}\n\nNext\n`
      const serialized = roundTrip(source)
      expect(serialized, marker).toBe(`Intro\n\n${marker}\n\nNext`)
      expect(readDocJson(serialized), marker).toEqual(readDocJson(source))

      if (marker.startsWith(' ')) {
        continue
      }

      withEditor(source, (editor) => {
        const refs = {
          originalSourceRef: { current: source },
          baseCanonicalRef: { current: editor.getMarkdown() },
          lastCommittedMarkdownRef: { current: source }
        }
        const start = secondParagraphStart(editor)
        editor.view.dispatch(editor.state.tr.insertText('X', start))
        commitRichMarkdownSerialization(editor, refs, roundTrip)
        editor.view.dispatch(editor.state.tr.delete(start, start + 1))
        const saved = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
        expect(saved, marker).toBe(source)
        expect(readDocJson(saved), marker).toEqual(readDocJson(source))
      })
    }

    for (const [source, expected] of UNESCAPED_CONTROLS) {
      expect(roundTrip(source), source).toBe(expected)
    }
  })

  it('preserves CRLF line endings when editing an escaped block marker paragraph', () => {
    const source = 'Intro\r\n\r\n\\- not a bullet here\r\n'
    withEditor(source, (editor) => {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      const start = secondParagraphStart(editor)
      editor.view.dispatch(editor.state.tr.insertText('X', start))
      commitRichMarkdownSerialization(editor, refs, roundTrip)
      editor.view.dispatch(editor.state.tr.delete(start, start + 1))
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(source)
    })
  })

  it('keeps a numbered line after a hard break inside a list item as text', () => {
    // Why: `15\\. März` lost its escape on save and reopened as a new list item.
    const source = '1. Anreise:  \n   15\\. März 2027\n2. Hotel buchen'
    expect(roundTrip(source)).toBe(source)
    expect(readDocJson(roundTrip(source))).toEqual(readDocJson(source))
  })

  it('saves indented text as the text it shows and leaves the rest of the file alone', () => {
    const source = 'Title\n=====\n\n* one\n\nend\n'
    withEditor(source, (editor) => {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      const indented = ['    total = w * h * 2', '    ', '\t- return my_sum'].map((text) => ({
        type: 'paragraph',
        content: [{ type: 'text', text }]
      }))
      editor.commands.insertContentAt(editor.state.doc.content.size, indented)
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        `${source}\ntotal = w * h * 2\n\n\n\n\\- return my_sum\n`
      )
      editor.commands.insertContentAt(secondParagraphStart(editor) + 'one'.length + 2, {
        type: 'listItem',
        content: indented.slice(0, 1)
      })
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        'Title\n=====\n\n* one\n* total = w * h * 2\n\nend\n\ntotal = w * h * 2\n\n\n\n\\- return my_sum\n'
      )
    })
  })

  it('leaves the wrapped lines of a list alone when an item is split in front of a space', () => {
    const source = '* one. two\n  goes on\n* three\n  goes on\n'
    withEditor(source, (editor) => {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      editor
        .chain()
        .setTextSelection(3 + 'one.'.length)
        .splitListItem('listItem')
        .run()
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        '* one.\n* two\n  goes on\n* three\n  goes on\n'
      )
    })
  })
})
