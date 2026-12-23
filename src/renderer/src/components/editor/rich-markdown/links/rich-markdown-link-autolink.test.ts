// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function typed(text: string): string {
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

function edited(initial: string, target: string, replacement: string): string {
  const codec = createRichMarkdownEditorCodec()
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(initial, codec),
    contentType: 'markdown'
  })
  try {
    let from = -1
    let to = -1
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return
      const index = node.text.indexOf(target)
      if (index >= 0) {
        from = pos + index
        to = from + target.length
      }
    })
    expect(from).toBeGreaterThanOrEqual(0)
    editor.view.dispatch(editor.state.tr.insertText(replacement, from, to))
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

  it('updates an autolink destination when its URL text is edited', () => {
    expect(edited('Open http://localhost:3000/app to test.', '3000', '8080')).toBe(
      'Open [http://localhost:8080/app](http://localhost:8080/app) to test.'
    )
  })

  it('keeps an explicit link destination when its own label is edited', () => {
    expect(edited('Open [docs](http://localhost:3000/app) to test.', 'docs', 'notes')).toBe(
      'Open [notes](http://localhost:3000/app) to test.'
    )
  })
})
