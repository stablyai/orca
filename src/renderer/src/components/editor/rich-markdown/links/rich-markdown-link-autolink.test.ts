// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function typed(text: string, pastedFirst?: string): string {
  const codec = createRichMarkdownEditorCodec()
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor('', codec),
    contentType: 'markdown'
  })
  try {
    if (pastedFirst) {
      editor.view.pasteText(pastedFirst)
    }
    // One character per transaction, the way typing reaches the autolink plugin.
    for (const char of text) {
      editor.view.dispatch(editor.state.tr.insertText(char))
    }
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
    element.remove()
  }
}

describe('rich markdown typed autolinks', () => {
  it('links only what GFM links, leaving file names that end in a country domain as text', () => {
    expect(
      typed(
        'edit README.md main.py:12 docs.rs/serde lib.rs see https://example.com/docs www.example.org me@example.com now '
      )
    ).toBe(
      'edit README.md main.py:12 docs.rs/serde lib.rs see [https://example.com/docs](https://example.com/docs) [www.example.org](http://www.example.org) [me@example.com](mailto:me@example.com) now'
    )
  })

  it('leaves text and urls typed after a link out of that link', () => {
    expect(typed(' for the details, or https://example.org/faq ', 'https://example.com/docs')).toBe(
      '[https://example.com/docs](https://example.com/docs) for the details, or [https://example.org/faq](https://example.org/faq)'
    )
  })
})
