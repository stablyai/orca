// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function saved(write: (editor: Editor) => void): string {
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
    write(editor)
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
    element.remove()
  }
}

function typed(text: string, pastedFirst?: string): string {
  return saved((editor) => {
    if (pastedFirst) {
      editor.view.pasteText(pastedFirst)
    }
    // One character per transaction, the way typing reaches the autolink plugin.
    for (const char of text) {
      editor.view.dispatch(editor.state.tr.insertText(char))
    }
  })
}

describe('rich markdown typed urls left unlinked', () => {
  it.each([
    'Ticket https://example.com/browse/some_ticket_id',
    'See https://github.com/a/b/tree/fix_the_bug, then test',
    'https://example.com/wiki/Foo_(a_b)_c',
    'https://example.com/x.html#object.__init__',
    '看https://example.com/a_b，再看',
    'www.example.com/_drafts_/~b?q[0]=x'
  ])('saves %j as typed', (text) => {
    expect(typed(text)).toBe(text)
  })

  // Dropping these escapes would turn the text into formatting when the file is opened again.
  it.each([
    ['https://example.com/a*b*c', 'https://example.com/a\\*b\\*c'],
    ['https://例子.测试/_a_/z', 'https://例子.测试/\\_a\\_/z'],
    ['http://my_app:80/a_b/_c_/d', 'http://my_app:80/a_b/\\_c\\_/d'],
    ['See "www.example.com/_a_/b", ok', 'See "www.example.com/\\_a\\_/b", ok'],
    ['Www.example.com/_a_/b, ok', 'Www.example.com/\\_a\\_/b, ok'],
    ['https://example.com/[a][b]/_c_/d', 'https://example.com/\\[a\\]\\[b\\]/\\_c\\_/d'],
    ['https://example.com/a(_b_', 'https://example.com/a(\\_b\\_'],
    ['https://example.com/a_b。_c_', 'https://example.com/a_b。\\_c\\_'],
    ['https://example.com/a\\*b', 'https://example.com/a\\\\\\*b'],
    [
      'https://example.com/a_, https://example.com/b_(c), ok',
      'https://example.com/a\\_, https://example.com/b\\_(c), ok'
    ]
  ])('keeps the escapes %j needs', (text, saved) => {
    expect(typed(text)).toBe(saved)
  })

  it('reaches a url in a table, and leaves backslashes in code beside a typed url', () => {
    const block = (type: string, text: string) => ({ type, content: [{ type: 'text', text }] })
    const cell = (type: string, text: string) => ({ type, content: [block('paragraph', text)] })
    const url = 'https://example.com/a_b, x'
    const code = block('codeBlock', 'https://example.com/c\\_d, x')
    const content = [
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', 'url')] },
          { type: 'tableRow', content: [cell('tableCell', url)] }
        ]
      },
      {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [block('paragraph', url), code] }]
      }
    ]
    const markdown = saved((editor) => editor.commands.setContent({ type: 'doc', content }))
    expect(markdown).toContain(`| ${url} |`)
    expect(markdown).toContain(`- ${url}`)
    expect(markdown).toContain('https://example.com/c\\_d, x')
  })

  it('still escapes markdown characters around the url', () => {
    expect(typed('*a https://example.com/a_b, b* [x](y)')).toBe(
      '\\*a https://example.com/a_b, b\\* \\[x\\](y)'
    )
  })
})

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
