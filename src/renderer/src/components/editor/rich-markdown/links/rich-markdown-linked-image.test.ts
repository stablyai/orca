// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { DOMSerializer } from '@tiptap/pm/model'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'

function markdownAfterCopyAndPaste(markdown: string): string {
  const codec = createRichMarkdownEditorCodec()
  const create = (content: string, element: HTMLElement | null = null): Editor =>
    new Editor({
      element,
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor(content, codec),
      contentType: 'markdown'
    })
  const source = create(markdown)
  const mount = document.createElement('div')
  const target = create('', mount)

  try {
    const copied = document.createElement('div')
    copied.appendChild(
      DOMSerializer.fromSchema(source.schema).serializeFragment(source.state.doc.content)
    )
    target.view.pasteHTML(copied.innerHTML)
    target.state.doc.check()
    return target.getMarkdown().trimEnd()
  } finally {
    source.destroy()
    target.destroy()
  }
}

describe('linked images through the HTML clipboard', () => {
  it.each([
    [
      'text before the image, then plain text',
      '[text ![a](i.png)](https://example.com) plain',
      '[text](https://example.com) [![a](i.png)](https://example.com) plain'
    ],
    [
      'text on both sides of the image, then plain text',
      '[x ![a](i.png) y](https://example.com) plain',
      '[x](https://example.com) [![a](i.png)](https://example.com) [y](https://example.com) plain'
    ],
    [
      'a linked image alone',
      '[![a](i.png)](https://example.com "Home")',
      '[![a](i.png)](https://example.com "Home")'
    ],
    [
      'an image next to a link',
      '![a](i.png) [text](https://example.com)',
      '![a](i.png) [text](https://example.com)'
    ]
  ])('keeps %s after copy and paste', (_name, markdown, expected) => {
    expect(markdownAfterCopyAndPaste(markdown)).toBe(expected)
  })
})
