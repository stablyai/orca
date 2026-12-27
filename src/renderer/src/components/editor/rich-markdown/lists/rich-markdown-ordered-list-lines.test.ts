// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { interruptsLazyContinuation } from './rich-markdown-ordered-list-lines'

function withEditor<T>(source: string, run: (editor: Editor) => T): T {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    return run(editor)
  } finally {
    editor.destroy()
  }
}

function outline(source: string): string[] {
  return withEditor(source, (editor) => {
    const blocks: string[] = []
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock) {
        const $inside = editor.state.doc.resolve(pos + 1)
        const path = Array.from(
          { length: $inside.depth },
          (_, depth) => $inside.node(depth + 1).type.name
        )
        blocks.push(`${path.join('>')}: ${node.textContent}`)
      }
    })
    return blocks
  })
}

function roundTrip(markdown: string): string {
  return withEditor(markdown, (editor) => editor.getMarkdown().trimEnd())
}

describe('interruptsLazyContinuation', () => {
  it.each(['> quote', '>quote', '>', '> [!NOTE]'])(
    'treats unindented blockquote line %j as interrupting an ordered list',
    (line) => {
      expect(interruptsLazyContinuation(line)).toBe(true)
    }
  )

  it.each(['plain continuation', 'a > b', '   > indented quote'])(
    'does not treat %j as an unindented paragraph interrupter',
    (line) => {
      expect(interruptsLazyContinuation(line)).toBe(false)
    }
  )
})

describe('blockquotes after ordered lists', () => {
  const item = 'orderedList>listItem>'

  function expectStableOutline(markdown: string, expected: string[]): void {
    expect(outline(markdown)).toEqual(expected)
    withEditor(markdown, (editor) => editor.state.doc.check())
    const once = roundTrip(markdown)
    expect(outline(once)).toEqual(expected)
    expect(roundTrip(once)).toBe(once)
  }

  it.each([
    [
      'a top-level blockquote directly after an ordered item',
      '1. First item\n> Top-level quote',
      [`${item}paragraph: First item`, 'blockquote>paragraph: Top-level quote']
    ],
    [
      'a tight blockquote without a space after >',
      '1. First item\n2. Second item\n>Note\n\nAfter',
      [
        `${item}paragraph: First item`,
        `${item}paragraph: Second item`,
        'blockquote>paragraph: Note',
        'paragraph: After'
      ]
    ],
    [
      'an indented blockquote nested inside an ordered item',
      '1. First item\n   > Nested quote',
      [`${item}paragraph: First item`, `${item}blockquote>paragraph: Nested quote`]
    ],
    [
      'a lazy continuation line containing an inline >',
      '1. First item\nx > y',
      [`${item}paragraph: First item\nx > y`]
    ]
  ])('preserves %s', (_name, markdown, expected) => {
    expectStableOutline(markdown, expected)
  })
})
