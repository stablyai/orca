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

function insertBeforeText(editor: Editor, text: string, prefix: string): number {
  let position = -1
  editor.state.doc.descendants((node, offset) => {
    if (position === -1 && node.isText && node.text === text) {
      position = offset
    }
    return position === -1
  })
  editor.view.dispatch(editor.state.tr.insertText(prefix, position))
  return position
}

function commitFirstEdit(editor: Editor, source: string, apply: () => void): string {
  const refs = {
    originalSourceRef: { current: source },
    baseCanonicalRef: { current: editor.getMarkdown() },
    lastCommittedMarkdownRef: { current: source }
  }
  apply()
  return commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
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

it.each([
  ['a blank line', ['<br>', '', '- [ ] task', '- [x] done', '']],
  ['no blank line', ['<br>', '- [ ] task', '']]
])('keeps the gap between an HTML line and a task list with %s', (_, head) => {
  const source = createBigSource(head)
  const editor = createEditor(source)
  try {
    const refs = createCommitRefs(editor, source)
    appendToText(editor, 'Intro paragraph.', 'XYZ')
    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
      source.replace('Intro paragraph.', 'Intro paragraph.XYZ')
    )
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

// An escaped block marker has to come back when the edit that dropped it is undone by Backspace.
it.each([
  ['bullet', '\\- not a bullet here', '- not a bullet here'],
  ['ordered item', '1\\. not a list', '1. not a list'],
  ['heading', '\\# not a heading', '# not a heading']
])('restores the escaped %s marker when the prefix is typed and deleted', (_, paragraph, text) => {
  const source = ['Intro', '', paragraph, ''].join('\n')
  const editor = createEditor(source)
  try {
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }
    const position = insertBeforeText(editor, text, 'X')
    commitRichMarkdownSerialization(editor, refs, roundTrip)
    editor.view.dispatch(editor.state.tr.delete(position, position + 1))
    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(source)
  } finally {
    editor.destroy()
  }
})

it('does not escape a marker after ordinary text on the same line', () => {
  const source = ['Intro', '', 'not a bullet - here', ''].join('\n')
  const editor = createEditor(source)
  try {
    expect(
      commitFirstEdit(editor, source, () => appendToText(editor, 'not a bullet - here', '!'))
    ).toBe(['Intro', '', 'not a bullet - here!', ''].join('\n'))
  } finally {
    editor.destroy()
  }
})
