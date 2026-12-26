// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { commitRichMarkdownSerialization } from './rich-markdown-serialization-commit'

function createEditor(source: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  return editor
}

function roundTrip(markdown: string): string {
  const editor = createEditor(markdown)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function appendToText(editor: Editor, text: string, suffix: string): void {
  let position = -1
  editor.state.doc.descendants((node, offset) => {
    if (position === -1 && node.isText && node.text === text) {
      position = offset + text.length
    }
    return position === -1
  })
  editor.view.dispatch(editor.state.tr.insertText(suffix, position))
}

const sections = Array.from(
  { length: 600 },
  (_, index) =>
    `## Section ${index}\n\nParagraph ${index} has enough filler text to push this file past fifty thousand characters.\n`
)

function createBigSource(head: string[], tail: string[] = []): string {
  return [
    '# Big doc',
    '',
    'Intro paragraph.',
    '',
    '* one',
    '* two',
    '',
    '| A | B |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    ...head,
    ...sections,
    ...tail
  ].join('\n')
}

function createCommitRefs(editor: Editor, source: string) {
  const refs = {
    originalSourceRef: { current: source },
    baseCanonicalRef: { current: editor.getMarkdown() },
    lastCommittedMarkdownRef: { current: source }
  }
  expect(refs.baseCanonicalRef.current.length).toBeGreaterThan(50_000)
  return refs
}

const MULTILINE_HTML = ['<div align="center">', '  <strong>Centered</strong>', '</div>', '']

it('parses and serializes CRLF multi-line HTML like LF', () => {
  const lf = ['Intro.', '', ...MULTILINE_HTML, 'Outro.', ''].join('\n')
  const crlf = lf.replaceAll('\n', '\r\n')
  const lfEditor = createEditor(lf)
  const crlfEditor = createEditor(crlf)
  try {
    expect(crlfEditor.state.doc.toJSON()).toEqual(lfEditor.state.doc.toJSON())
    expect(crlfEditor.getMarkdown()).toBe(lfEditor.getMarkdown())
  } finally {
    lfEditor.destroy()
    crlfEditor.destroy()
  }
})

it.each([
  ['LF', '\n'],
  ['CRLF', '\r\n']
])(
  'keeps untouched %s source around multi-line HTML blocks beyond the character-level cap',
  (_, eol) => {
    const source = createBigSource(MULTILINE_HTML).replaceAll('\n', eol)
    const editor = createEditor(source)
    try {
      const refs = createCommitRefs(editor, source)

      appendToText(editor, 'Intro paragraph.', 'XYZ')
      const outside = source.replace('Intro paragraph.', 'Intro paragraph.XYZ')
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(outside)

      appendToText(editor, 'Centered', '!')
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        outside.replace('Centered</strong>', 'Centered!</strong>')
      )
    } finally {
      editor.destroy()
    }
  }
)

it('keeps other blocks and cell indentation when a table with entity spaces is edited beyond the cap', () => {
  const source = createBigSource([
    'Sizes:',
    '',
    '| Key | Size |',
    '|---|---|',
    '| root | 10&nbsp;kg |',
    '| &nbsp;&nbsp;sub | &emsp;**&nbsp;1** |',
    '',
    '__bold__ &#36;x&#36; foo&#64;ex.com &copy;',
    ''
  ])
  const editor = createEditor(source)
  try {
    const refs = createCommitRefs(editor, source)
    appendToText(editor, 'root', 'X')
    const saved = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
    const [before, after] = source.split(/\| Key[^]*?\*\* \|\n/)
    expect(saved.startsWith(before)).toBe(true)
    expect(saved.endsWith(after)).toBe(true)
    const reopened = createEditor(saved)
    try {
      expect(reopened.state.doc.toJSON()).toEqual(editor.state.doc.toJSON())
    } finally {
      reopened.destroy()
    }
  } finally {
    editor.destroy()
  }
})

it('parses and round-trips list-nested tilde code fences like backtick fences', () => {
  const backtickSource = [
    '- item',
    '',
    '    ```ts',
    '    const a = 1',
    '      const b = 2',
    '    ```',
    ''
  ].join('\n')
  const tildeSource = [
    '- item',
    '',
    '    ~~~ts',
    '    const a = 1',
    '      const b = 2',
    '    ~~~',
    ''
  ].join('\n')

  const backtickEditor = createEditor(backtickSource)
  const tildeEditor = createEditor(tildeSource)
  try {
    expect(tildeEditor.state.doc.toJSON()).toEqual(backtickEditor.state.doc.toJSON())
    expect(tildeEditor.getMarkdown()).toBe(backtickEditor.getMarkdown())
  } finally {
    backtickEditor.destroy()
    tildeEditor.destroy()
  }
})

it.each([
  ['at the end of the file', 'last words', 'last words', { type: 'hardBreak' }, 'last words'],
  ['before a word', 'last ', 'last words', { type: 'hardBreak' }, 'last   \nwords'],
  ['before a word of a list', 'first ', '* first item', { type: 'hardBreak' }, '* first   \nitem'],
  ['at the end of a heading', 'Setext', 'Setext', { type: 'text', text: ' ' }, 'Setext ']
])(
  'keeps every other line when whitespace that Markdown cannot hold is typed %s',
  (_, before, line, typed, savedLine) => {
    const source = createBigSource(['Setext', '======', ''], ['* first item', '', 'last words', ''])
    const editor = createEditor(source)
    try {
      const refs = createCommitRefs(editor, source)
      let position = -1
      editor.state.doc.descendants((node, offset) => {
        if (node.text?.startsWith(before)) {
          position = offset + before.length
        }
      })
      editor.commands.insertContentAt(position, typed)
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        source.replace(line, savedLine)
      )
    } finally {
      editor.destroy()
    }
  }
)
