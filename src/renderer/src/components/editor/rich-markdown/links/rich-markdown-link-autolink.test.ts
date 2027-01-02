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

function saved(write: (editor: Editor) => void, markdown = ''): string {
  return withEditor(markdown, (editor) => {
    write(editor)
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

function typed(text: string): string {
  return saved((editor) => {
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

  it('links the selection to one pasted url, and pastes a url with other content', () => {
    const docs = 'https://example.com/docs'
    const pastedOverText = (paste: (view: Editor['view']) => void) =>
      saved((editor) => {
        editor.commands.setContent('old text')
        editor.commands.selectAll()
        paste(editor.view)
      })
    for (const text of [docs, `${docs}\n`, `${docs}\r\n`, `\n${docs}`]) {
      expect(pastedOverText((view) => view.pasteText(text))).toBe(
        '[old text](https://example.com/docs)'
      )
    }
    expect(pastedOverText((view) => view.pasteText(`${docs}\nnotes`))).toBe(
      '[https://example.com/docs](https://example.com/docs)\n\nnotes'
    )
    expect(pastedOverText((view) => view.pasteHTML(`<p>${docs}<br>notes</p>`))).toBe(
      '[https://example.com/docs](https://example.com/docs)  \nnotes'
    )
    expect(
      pastedOverText((view) =>
        view.pasteHTML(`<p>${docs}<img src="https://example.com/x.png"></p>`)
      )
    ).toBe('[https://example.com/docs](https://example.com/docs)![](https://example.com/x.png)')
  })

  it.each([
    ['<a href="https://example.com">https://example.com</a>', '[Guide](https://example.com)'],
    [
      '<a href="https://www.example.com/docs/">example.com/docs</a>',
      '[Guide](http://example.com/docs)'
    ],
    [
      '<a href="https://other.com">https://example.com</a>',
      '[https://example.com](https://other.com)'
    ],
    [
      '<a href="https://example.com" title="Docs">https://example.com</a>',
      '[https://example.com](https://example.com "Docs")'
    ]
  ])('pasting %s over Guide produces %s', (html, expected) => {
    const markdown = saved((editor) => {
      editor.commands.setTextSelection({ from: 1, to: 6 })
      editor.view.pasteHTML(html)
    }, 'Guide')
    expect(markdown).toBe(expected)
  })

  it('keeps the destination of a labelled link pasted over part of a bare url', () => {
    const markdown = saved((editor) => {
      editor.commands.setTextSelection({ from: 9, to: 16 })
      editor.view.pasteHTML('<a href="https://example.com">README.md</a>')
    }, 'https://example.com')
    expect(openedLinks(markdown)).toEqual(['https://README.md.com -> https://example.com'])
  })

  it('updates a selected link destination when pasting a plain-text URL', () => {
    const markdown = saved((editor) => {
      editor.commands.setTextSelection({ from: 1, to: 6 })
      editor.view.pasteText('example.com')
    }, '[Guide](https://old.com)')
    expect(markdown).toBe('[Guide](http://example.com)')
  })

  it('keeps the destination of a copied link with a URL-like label pasted over selected text', () => {
    const href = 'https://github.com/stablyai/orca/blob/main/README.md'
    const html = withEditor(`[README.md](${href})`, (editor) => {
      editor.commands.selectAll()
      return editor.view.serializeForClipboard(editor.state.selection.content()).dom.innerHTML
    })
    const markdown = saved((editor) => {
      editor.commands.selectAll()
      editor.view.pasteHTML(html)
    }, 'Guide')
    expect(openedLinks(markdown)).toEqual([`README.md -> ${href}`])
  })

  it('pastes web text without the page style of its links and headings, keeping real formatting', () => {
    const page = `<h2 style="font-weight: 600"><span style="font-weight: bold">Install</span> <i>it</i></h2>
      <p>See <a href="https://example.com/a" style="text-decoration: underline">a <b>b</b></a>,
      <a href="https://example.com/c"><span style="text-decoration: underline">c</span></a>,
      <u>d</u> and <span style="font-weight: 600">e</span></p>`
    expect(saved((editor) => editor.view.pasteHTML(page))).toBe(
      '## Install *it*\n\nSee [a **b**](https://example.com/a), ' +
        '[c](https://example.com/c), ++d++ and **e**'
    )
  })

  it('keeps the urls and backticks of pasted inline code, and links the ones beside it', () => {
    const page = `<p>Run <code>curl -fsSL https://a.b/install.sh | sh</code>, then
      <code>SELECT \`id\` FROM t</code>. See https://a.b/docs or \`make help\`, and
      <a href="https://a.b/c"><code>https://a.b</code></a></p>`
    expect(saved((editor) => editor.view.pasteHTML(page))).toBe(
      'Run `curl -fsSL https://a.b/install.sh | sh`, then ``SELECT `id` FROM t``. ' +
        'See [https://a.b/docs](https://a.b/docs) or `make help`, and [`https://a.b`](https://a.b/c)'
    )
    const line = 'Run `git clone https://a.b/c.git`, then open'
    expect(saved((editor) => editor.view.pasteText(`${line} https://a.b/d`))).toBe(
      `${line} [https://a.b/d](https://a.b/d)`
    )
    // The new code can reach the edge of the document.
    expect(saved((editor) => editor.view.pasteHTML('<ul><li>run `b`</li></ul>'))).toBe('- run `b`')
  })

  it('keeps a url in inline code closed by hand, and links the ones beside it', () => {
    // Shortcuts such as the closing backtick only run from the view's text input.
    const type = (editor: Editor, text: string) => {
      for (const char of text) {
        const { from, to } = editor.state.selection
        const insert = () => editor.state.tr.insertText(char)
        if (
          !editor.view.someProp('handleTextInput', (run) =>
            run(editor.view, from, to, char, insert)
          )
        ) {
          editor.view.dispatch(insert())
        }
      }
    }
    const url = 'https://a.b/c'
    expect(saved((editor) => type(editor, `Run \`curl ${url} | sh\`, see ${url} now`))).toBe(
      `Run \`curl ${url} | sh\`, see [${url}](${url}) now`
    )
    const pastedUrl = saved((editor) => {
      type(editor, 'Run `curl "')
      editor.view.pasteText(url)
      type(editor, '"`, then')
    })
    expect(pastedUrl).toBe(`Run \`curl "${url}"\`, then`)

    // A link with its own label keeps its destination.
    const closedInLabel = saved((editor) => {
      editor.commands.setTextSelection(1 + `See \`${url}`.length)
      type(editor, '`')
    }, `[See \\\`${url} here](${url})`)
    expect(closedInLabel).toBe(`[See \`${url}\` here](${url})`)
    const editedLabel = saved((editor) => {
      editor.commands.setTextSelection({ from: url.length, to: url.length + 1 })
      type(editor, 'd')
    }, `[${url}\\\`](${url})`)
    expect(editedLabel).toBe(`[https://a.b/d\\\`](${url})`)
  })

  it('keeps text typed beside a link out of it, and a replaced label in it', () => {
    const type = (editor: Editor, text: string) => {
      for (const char of text) {
        editor.view.dispatch(editor.state.tr.insertText(char))
      }
    }
    const edited = (markdown: string, from: number, to: number, text: string) =>
      saved((editor) => {
        editor.commands.setContent(markdown, { contentType: 'markdown' })
        editor.commands.setTextSelection({ from, to })
        type(editor, text)
      })
    const url = 'https://a.b/c'
    const afterPaste = saved((editor) => {
      editor.view.pasteText(url)
      type(editor, ', ok')
    })
    expect(afterPaste).toBe(`[${url}](${url}), ok`)
    expect(edited(`- [guide](${url})`, 8, 8, '、次')).toBe(`- [guide](${url})、次`)
    expect(edited(`- [guide](${url})`, 3, 3, 'The ')).toBe(`- The [guide](${url})`)
    expect(edited(`- [guide](${url})`, 3, 8, 'docs')).toBe(`- [docs](${url})`)
    expect(edited(`- [the guide](${url})`, 7, 12, 'docs')).toBe(`- [the docs](${url})`)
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
    const markdown = saved((editor) => {
      const start = 1 + 'Requires react@18.'.length
      editor.view.dispatch(editor.state.tr.insertText('3.1', start, start + '2.0'.length))
    }, 'Requires react@18.2.0 or later.')
    expect(markdown).toBe('Requires react@18.3.1 or later.')
  })
})
