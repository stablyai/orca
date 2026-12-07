import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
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

function withEditor<T>(source: string, run: (editor: Editor) => T): T {
  const editor = createEditor(source)
  try {
    return run(editor)
  } finally {
    editor.destroy()
  }
}

function roundTrip(markdown: string): string {
  return withEditor(markdown, (editor) => editor.getMarkdown())
}

function blockTypes(markdown: string): string[] {
  return withEditor(markdown, (editor) => editor.state.doc.children.map((node) => node.type.name))
}

function paragraphStart(editor: Editor, index: number): number {
  const starts: number[] = []
  editor.state.doc.descendants((node, offset) => {
    if (node.isTextblock) {
      starts.push(offset + 1)
    }
  })
  return starts[index]
}

function save(editor: Editor, refs: Parameters<typeof commitRichMarkdownSerialization>[1]) {
  return commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
}

function createRefs(editor: Editor, source: string) {
  return {
    originalSourceRef: { current: source },
    baseCanonicalRef: { current: editor.getMarkdown() },
    lastCommittedMarkdownRef: { current: source }
  }
}

// [name, source line, saved form when it differs]: every row is a paragraph whose first characters
// would open a list, heading, rule or quote on reparse without the backslash.
const ESCAPED_PARAGRAPHS: [string, string, string?][] = [
  ['dash', '\\- x'],
  ['plus', '\\+ x'],
  ['heading', '\\# x'],
  ['heading level 2', '\\## x'],
  ['ordered dot', '1\\. x'],
  ['ordered paren', '1\\) x'],
  ['ordered 12', '12\\. x'],
  ['quote', '\\> x', '&gt; x'],
  ['dash after dash', '\\- \\- x', '\\- - x'],
  ['indented dash', '  \\- x'],
  ['thematic break', '\\---'],
  ['after a hard break', 'a  \n\\- b'],
  ['after a soft break', 'a\n\\- b'],
  ['ordered 1 after a break', 'a\n1\\. b'],
  ['setext underline after a break', 'a  \n\\---']
]

describe('block markers at the start of a paragraph line', () => {
  it.each(ESCAPED_PARAGRAPHS)('keeps the backslash for %s', (_name, line, saved = line) => {
    const source = `Intro\n\n${line}`
    expect(roundTrip(source)).toBe(`Intro\n\n${saved}`)
    expect(blockTypes(source)).toEqual(['paragraph', 'paragraph'])
    expect(blockTypes(roundTrip(source))).toEqual(['paragraph', 'paragraph'])
  })

  it.each(ESCAPED_PARAGRAPHS.filter(([, line]) => !line.startsWith(' ')))(
    'returns the original bytes after typing and deleting for %s',
    (_name, line) => {
      const source = `Intro\n\n${line}\n`
      withEditor(source, (editor) => {
        const refs = createRefs(editor, source)
        const start = paragraphStart(editor, 1)
        editor.view.dispatch(editor.state.tr.insertText('X', start))
        expect(save(editor, refs)).toContain('X')
        editor.view.dispatch(editor.state.tr.delete(start, start + 1))
        const saved = save(editor, refs)
        expect(saved).toBe(source)
        expect(blockTypes(saved)).toEqual(['paragraph', 'paragraph'])
      })
    }
  )

  it('leaves untouched escaped paragraphs as they were', () => {
    const source = 'Intro\n\n\\- x\n\n1\\. y\n\n\\---\n'
    withEditor(source, (editor) => {
      const refs = createRefs(editor, source)
      editor.view.dispatch(editor.state.tr.insertText('!', paragraphStart(editor, 0) + 5))
      expect(save(editor, refs)).toBe(source.replace('Intro', 'Intro!'))
    })
  })

  it('keeps the backslash of a paragraph inside a list item and a quote', () => {
    const source = '- \\- x\n- 1\\. y\n\n> \\# z\n'
    expect(roundTrip(source)).toBe(source.trimEnd())
    expect(blockTypes(source)).toEqual(['bulletList', 'blockquote'])
    expect(withEditor(roundTrip(source), (editor) => editor.getJSON())).toEqual(
      withEditor(source, (editor) => editor.getJSON())
    )
  })

  it.each([
    ['bullet list', '- x', '- x'],
    ['ordered list', '1. x', '1. x'],
    ['nested list', '- a\n  - b', '- a\n  - b'],
    ['heading', '# x', '# x'],
    ['thematic break', '---', '---'],
    ['marker in the middle', 'a - b + c # d 1. e', 'a - b + c # d 1. e'],
    ['marker without a space', '-x and +y and #z', '-x and +y and #z'],
    ['number without a space', '1.5 and 2)x', '1.5 and 2)x'],
    ['dashes in a word', 'a---b', 'a---b'],
    ['later ordered number', 'a\n2. b', 'a\n2. b'],
    ['dash inside a table cell', '| a |\n| --- |\n| - x |', '\n| a   |\n| --- |\n| - x |\n']
  ])('does not change %s', (_name, source, saved) => {
    expect(roundTrip(source)).toBe(saved)
  })
})
