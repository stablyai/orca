// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'

import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { findRichMarkdownSearchMatches } from './rich-markdown-search'

function replaceAll(markdown: string, query: string, replacement: string): string {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
  try {
    const matches = findRichMarkdownSearchMatches(editor.state.doc, query)
    const tr = editor.state.tr
    for (const match of matches.toReversed()) {
      tr.insertText(replacement, match.from, match.to)
    }
    editor.view.dispatch(tr)
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

describe('rich Markdown search across soft line breaks', () => {
  it('matches the whole whitespace run around a soft break and replaces all of it', () => {
    expect(replaceAll('1. one setup\n   script\n', 'setup script', 'X')).toBe('1. one X')
    expect(replaceAll('setup \nscript\n', 'setup script', 'X')).toBe('X')
    expect(replaceAll('para setup\n    script end\n', 'setup script', 'X')).toBe('para X end')
    expect(replaceAll('setup\n\nscript\n', 'setup script', 'X')).toBe('setup\n\nscript')
  })
})
