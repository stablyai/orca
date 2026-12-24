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

it('changes only the second checklist marker in one row of a large table', () => {
  const rows = Array.from(
    { length: 1500 },
    (_, i) => `| ${i} | Settings -> my_exports | https://example.com/guide | [ ] | [ ] |`
  )
  const source = ['| id | step | guide | Mac | Linux |', '|---|---|---|---|---|', ...rows, ''].join(
    '\n'
  )
  const editor = createEditor(source)
  try {
    const refs = createCommitRefs(editor, source)
    let marker = 0
    let position = -1
    editor.state.doc.descendants((node, offset) => {
      if (node.isText && node.text === '[ ]' && marker++ === 750 * 2 + 1) {
        position = offset + 1
      }
      return position === -1
    })
    editor.view.dispatch(editor.state.tr.insertText('x', position, position + 1))
    const expected = source.replace(rows[750], rows[750].replace('[ ] | [ ]', '[ ] | [x]'))
    expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(expected)
  } finally {
    editor.destroy()
  }
})

it('keeps existing row spacing when widening a header and editing, inserting and deleting rows', () => {
  const rows = Array.from({ length: 1500 }, (_, i) => `| ${i} | Export my_file -> Settings | [ ] |`)
  const source = ['| Key | Step | Done |', '|:---|:---:|---:|', ...rows, ''].join('\n')
  const editor = createEditor(source)
  try {
    const refs = createCommitRefs(editor, source)
    const edited = source
      .replace('Key', 'Reference')
      .replace(`${rows[250]}\n`, '')
      .replace(rows[750], rows[750].replace('[ ]', '[x]'))
      .replace(rows[1250], `| new | extra | done |\n${rows[1250]}`)
    editor.commands.setContent(edited, { contentType: 'markdown' })

    const { markdown } = commitRichMarkdownSerialization(editor, refs, roundTrip)
    expect(markdown).toBe(edited.replace('| new |', '| new       |'))
    expect(roundTrip(markdown)).toBe(editor.getMarkdown())
  } finally {
    editor.destroy()
  }
})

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
