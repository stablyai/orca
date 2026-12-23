// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function withEditor<T>(markdown: string, run: (editor: Editor) => T): T {
  const codec = createRichMarkdownEditorCodec()
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
  try {
    return run(editor)
  } finally {
    editor.destroy()
    element.remove()
  }
}

function typed(text: string): string {
  return withEditor('', (editor) => {
    // One character per transaction, the way typing reaches the autolink plugin.
    for (const char of text) {
      editor.view.dispatch(editor.state.tr.insertText(char))
    }
    return editor.getMarkdown().trimEnd()
  })
}

function openedLinks(markdown: string): string[] {
  return withEditor(markdown, (editor) => {
    const links: string[] = []
    editor.state.doc.descendants((node) => {
      const link = node.marks.find((mark) => mark.type.name === 'link')
      if (link) {
        links.push(`${node.text} -> ${link.attrs.href}`)
      }
    })
    return links
  })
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
})

describe('rich markdown autolinks in an opened file', () => {
  it('leaves package versions as text, as GitHub and the preview do', () => {
    for (const text of [
      'react@18.2.0',
      'Tested with react@18.2.0, vite@5.0.1.',
      'pnpm add @scope/pkg@1.2.3',
      'node@v20.1',
      'git clone git@10.0.0.1:repo',
      'x@foo.com_',
      'x@foo.com-'
    ]) {
      expect(openedLinks(text), text).toEqual([])
    }
  })

  it('still links email addresses', () => {
    expect(openedLinks('Mail a.b+c@d.co.uk, me@foo_bar.com or react@18.2.0-beta.x.')).toEqual([
      'a.b+c@d.co.uk -> mailto:a.b+c@d.co.uk',
      'me@foo_bar.com -> mailto:me@foo_bar.com',
      'react@18.2.0-beta.x -> mailto:react@18.2.0-beta.x'
    ])
  })

  it('saves an edited version without a mailto link', () => {
    const saved = withEditor('Requires react@18.2.0 or later.', (editor) => {
      const start = 1 + 'Requires react@18.'.length
      editor.view.dispatch(editor.state.tr.insertText('3.1', start, start + '2.0'.length))
      return editor.getMarkdown().trimEnd()
    })
    expect(saved).toBe('Requires react@18.3.1 or later.')
  })
})
