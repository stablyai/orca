// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function withEditor<T>(run: (editor: Editor) => void, read: (editor: Editor) => T, source = ''): T {
  const codec = createRichMarkdownEditorCodec()
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    run(editor)
    return read(editor)
  } finally {
    editor.destroy()
    element.remove()
  }
}

const readMarkdown = (editor: Editor): string => editor.getMarkdown().trimEnd()

function type(editor: Editor, text: Iterable<string>): void {
  for (const chunk of text) {
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(chunk, from, to)
    const handled = editor.view.someProp('handleTextInput', (handle) =>
      handle(editor.view, from, to, chunk, insert)
    )
    if (!handled) {
      editor.view.dispatch(insert())
    }
  }
}

function typed(text: Iterable<string>): string {
  return withEditor((editor) => type(editor, text), readMarkdown)
}

describe('rich markdown typed links', () => {
  it('links typed markdown links', () => {
    const line = 'See [`run`](https://example.com/a_(b)) or [the guide](docs/guide.md) first'
    expect(typed(line)).toBe(line)
    expect(typed('call fn[0](a) first')).toBe('call fn\\[0\\](a) first')
    expect(typed('See [the docs](https://example.com/guide) for the flag.')).toBe(
      'See [the docs](https://example.com/guide) for the flag.'
    )
    expect(typed('**[guide](docs/guide.md)** first')).toBe('[**guide**](docs/guide.md) first')
  })

  it('keeps typed text that a link or list rule would drop, and a snippet inserted in one go', () => {
    expect(typed('[1](docs/a.md). first')).toBe('[1](docs/a.md). first')
    expect(typed('see [_id](docs/id.md) and user_id first')).toBe(
      'see [\\_id](docs/id.md) and user_id first'
    )
    expect(typed('[all *.md](docs/*) first')).toBe('\\[all *.md\\](docs/*) first')
    expect(typed('see [a](docs\\) first')).toBe('see \\[a\\](docs\\\\) first')
    expect(typed('see [a](u<b>) first')).toBe('see \\[a\\](u&lt;b&gt;) first')
    expect(typed([' **bold**', ' [a](docs/a.md)', ' end'])).toBe(
      ' \\*\\*bold\\*\\* \\[a\\](docs/a.md) end'
    )
  })

  it('links a typed label to a pasted url', () => {
    const markdown = withEditor((editor) => {
      type(editor, 'see [docs](')
      editor.view.pasteText('https://example.com/a_b')
      type(editor, ') first')
    }, readMarkdown)
    expect(markdown).toBe('see [docs](https://example.com/a_b) first')
  })

  it('keeps delimiters in links or code from pairing with a later delimiter', () => {
    expect(typed('- [_id](docs/id.md): `user_id` field')).toBe(
      '- [\\_id](docs/id.md): `user_id` field'
    )
    expect(typed('- [_id](docs/id.md): see https://e.com/user_id now')).toBe(
      '- [\\_id](docs/id.md): see [https://e.com/user_id](https://e.com/user_id) now'
    )
    expect(typed('- [_app.tsx](src/_app.tsx) and [_document.tsx](src/_document.tsx) here')).toBe(
      '- [\\_app.tsx](src/_app.tsx) and [\\_document.tsx](src/_document.tsx) here'
    )
    expect(typed('- [*.md](docs/) and `a*b` c')).toBe('- [*.md](docs/) and `a*b` c')
    expect(typed('see [*](u)a* b')).toBe('see [*](u)a* b')
    expect(typed('see [~~old~~](docs/a.md) and ~~new~~ now')).toBe(
      'see [\\~\\~old\\~\\~](docs/a.md) and ~~new~~ now'
    )
  })

  it('keeps a typed image rule from swallowing a link between two images', () => {
    const line = '![alt](my file.png) see [docs](https://e.com/x) ![b](b.png) z'
    expect(typed(line)).toBe(
      '!\\[alt\\](my file.png) see [docs](https://e.com/x) !\\[b\\](b.png) z'
    )
  })

  it('still turns a typed image after a link into an image', () => {
    expect(typed('see [docs](https://e.com/x) ![b](b.png) first')).toBe(
      'see [docs](https://e.com/x) ![b](b.png) first'
    )
  })

  it('keeps a pre-existing link label from pairing with a later delimiter', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '_')
      },
      readMarkdown,
      'see [_id](docs/id.md) and user'
    )
    expect(markdown).toBe('see [\\_id](docs/id.md) and user\\_')
  })

  it('still formats text typed around a link', () => {
    const edited = (source: string, run: (editor: Editor) => void): string =>
      withEditor(run, readMarkdown, source)
    const typeAt = (editor: Editor, at: 'start' | 'end', text: string): void => {
      editor.commands.setTextSelection(at === 'start' ? 1 : editor.state.doc.content.size - 1)
      type(editor, text)
    }
    for (const mark of ['**', '~~']) {
      const pastedUrl = edited('', (editor) => {
        type(editor, `see ${mark}`)
        editor.view.pasteText('https://e.com/x')
        type(editor, `${mark} now`)
      })
      expect(pastedUrl).toBe(`see [${mark}https://e.com/x${mark} now](https://e.com/x)`)
      const wholeLine = edited('[guide](docs/a.md) more', (editor) => {
        typeAt(editor, 'start', mark)
        typeAt(editor, 'end', mark)
      })
      expect(wholeLine).toBe(`${mark}[guide](docs/a.md) more${mark}`)
    }
    expect(edited('https://e.com/x', (editor) => typeAt(editor, 'end', ' and **b** ok'))).toBe(
      '[https://e.com/x and **b** ok](https://e.com/x)'
    )
    expect(edited('[guide](docs/a.md)', (editor) => typeAt(editor, 'start', '**b** '))).toBe(
      '**b** [guide](docs/a.md)'
    )
    expect(typed('~~a@b.com now~~ first')).toBe('~~a@b.com now~~ first')
  })

  it.each(['**bold**', '~~gone~~'])('formats %s appended to an active link', (text) => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, ` ${text}`)
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe(`[guide ${text}](u)`)
  })

  it.each([
    ['guide more', 6, ' **bold**', '[guide **bold** more](u)'],
    ['guide old', { from: 7, to: 10 }, '**bold**', '[guide **bold**](u)']
  ] as const)('formats text edited inside %s', (label, selection, input, expected) => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(selection)
        type(editor, input)
      },
      readMarkdown,
      `[${label}](u)`
    )
    expect(markdown).toBe(expected)
  })

  it('formats a link when the opening stars arrive in one input event', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(6)
        type(editor, [' ', '**', 'a', '*', '*'])
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe('[guide **a**](u)')
  })

  it('formats delimiters pasted into an active link', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        editor.view.pasteText(' **a')
        type(editor, '**')
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe('[guide **a**](u)')
  })

  it('keeps delimiters in an autolinked email label protected', () => {
    const result = withEditor(
      (editor) => {
        editor.view.pasteText('~~a@b.com x')
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '~~')
      },
      (editor) => ({
        markdown: readMarkdown(editor),
        links: Array.from(editor.view.dom.querySelectorAll('a'), (node) => [
          node.textContent,
          node.getAttribute('href')
        ])
      })
    )
    expect(result).toEqual({
      markdown: '[~~a@b.com](mailto:~~a@b.com) x~~',
      links: [['~~a@b.com', 'mailto:~~a@b.com']]
    })
  })

  it('keeps delimiters in a pasted link label protected', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        editor.commands.insertContent('<a href="u">**a</a> tail')
        type(editor, '**')
      },
      readMarkdown,
      'hello '
    )
    expect(markdown).toBe('hello [**a](u) tail**')
  })

  it('formats delimiters typed before a link is applied over the text', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(1)
        type(editor, '**a')
        editor.commands.selectAll()
        editor.view.pasteText('https://e.com/u')
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '**')
      },
      readMarkdown,
      'guide'
    )
    expect(markdown).toBe('[**aguide**](https://e.com/u)')
  })

  it('maps an opener left of an undone edit from its original position', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(4)
        type(editor, '**')
        editor.view.dispatch(closeHistory(editor.state.tr).insertText('XXXXX', 2, 2))
        editor.view.dispatch(editor.state.tr.delete(7, 8).setMeta('addToHistory', false))
        editor.commands.undo()
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '**')
      },
      readMarkdown,
      '[aa bb cc](u)'
    )
    expect(markdown).toBe('[a **bb cc**](u)')
  })

  it('moves an undoable opener with edits outside history', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(6)
        type(editor, ' **a')
        editor.view.dispatch(closeHistory(editor.state.tr).insertText('x', 7, 9))
        editor.view.dispatch(editor.state.tr.insertText('z', 2).setMeta('addToHistory', false))
        editor.commands.undo()
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '**')
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe('[gzuide **a**](u)')
  })

  it('completes a typed opener restored by undoing its replacement', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(6)
        type(editor, ' **a')
        editor.view.dispatch(closeHistory(editor.state.tr).insertText('x', 7, 9))
        editor.commands.undo()
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '**')
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe('[guide **a**](u)')
  })

  it.each([
    ['replaces', (editor: Editor) => type(editor, 'x')],
    ['deletes', (editor: Editor) => editor.view.dispatch(editor.state.tr.deleteSelection())]
  ])('restores an opener in a link undone after select-all %s', (_kind, replaceAll) => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, ' **a')
        editor.view.dispatch(closeHistory(editor.state.tr))
        editor.commands.selectAll()
        replaceAll(editor)
        editor.commands.undo()
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '**')
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe('[guide **a**](u)')
  })

  it('completes a typed opener restored by redo', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(6)
        type(editor, ' **a')
        editor.commands.undo()
        editor.commands.redo()
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, '**')
      },
      readMarkdown,
      '[guide](u)'
    )
    expect(markdown).toBe('[guide **a**](u)')
  })

  it.each(['~~~foo~~~', '~~~foo@example.com~~~', '~~foo~~~'])(
    'keeps longer tilde runs literal when pasting %s',
    (text) => {
      const html = withEditor(
        (editor) => {
          editor.view.pasteText(text)
        },
        (editor) => editor.view.dom.querySelector('p')?.innerHTML
      )
      expect(html).toBe(text)
    }
  )

  it('keeps a typed triple tilde run literal', () => {
    const html = withEditor(
      (editor) => type(editor, '~~~foo~~~'),
      (editor) => editor.view.dom.querySelector('p')?.innerHTML
    )
    expect(html).toBe('~~~foo~~~')
  })

  it('only links the struck address when punctuation splits the pasted text', () => {
    const result = withEditor(
      (editor) => {
        editor.view.pasteText('~~a@b.com~~。~~z@b.com~~')
      },
      (editor) => ({
        text: editor.view.dom.textContent,
        struck: Array.from(editor.view.dom.querySelectorAll('s'), (node) => node.textContent),
        links: Array.from(editor.view.dom.querySelectorAll('a'), (node) => [
          node.textContent,
          node.getAttribute('href')
        ])
      })
    )
    expect(result).toEqual({
      text: 'a@b.com。~~z@b.com~~',
      struck: ['a@b.com'],
      links: [['a@b.com', 'mailto:a@b.com']]
    })
  })

  it('links a pasted email address that contains a tilde', () => {
    for (const email of ['foo~bar@example.com', '~~a@b.com']) {
      const markdown = withEditor((editor) => {
        editor.view.pasteText(email)
      }, readMarkdown)
      expect(markdown).toBe(`[${email}](mailto:${email})`)
    }
  })

  it('links a typed email address that contains a tilde', () => {
    expect(typed('see foo~bar@example.com now')).toBe(
      'see [foo~bar@example.com](mailto:foo~bar@example.com) now'
    )
  })

  it('links the address inside a pasted strikethrough span', () => {
    const paste = (text: string): string =>
      withEditor((editor) => {
        editor.view.pasteText(text)
      }, readMarkdown)
    expect(paste('foo~bar@example.com')).toBe('[foo~bar@example.com](mailto:foo~bar@example.com)')
    expect(paste('~~a@b.com~~')).toBe('[~~a@b.com~~](mailto:a@b.com)')
    expect(paste('~~a@b.com now~~')).toBe('~~[a@b.com](mailto:a@b.com) now~~')
    expect(paste('~~foo~bar@example.com~~')).toBe(
      '[~~foo~bar@example.com~~](mailto:foo~bar@example.com)'
    )
    expect(paste('~~foo~bar@example.com now~~')).toBe(
      '~~[foo~bar@example.com](mailto:foo~bar@example.com) now~~'
    )
  })

  it('links a struck scheme url up to its closing delimiter and round-trips', () => {
    const pasted = withEditor(
      (editor) => {
        editor.view.pasteText('~~https://e.com~~')
      },
      (editor) => ({
        markdown: readMarkdown(editor),
        links: Array.from(editor.view.dom.querySelectorAll('a'), (node) => [
          node.textContent,
          node.getAttribute('href')
        ]),
        struck: Array.from(editor.view.dom.querySelectorAll('s'), (node) => node.textContent)
      })
    )
    expect(pasted).toEqual({
      markdown: '[~~https://e.com~~](https://e.com)',
      links: [['https://e.com', 'https://e.com']],
      struck: ['https://e.com']
    })
    expect(withEditor(() => {}, readMarkdown, pasted.markdown)).toBe(pasted.markdown)
  })

  it.each([
    ['~~foo~~bar@example.com', '~~foo~~bar@example.com'],
    ['~~foo~x bar~~baz@example.com', '~~foo\\~x bar~~baz@example.com'],
    ['~~@example.com~~', '~~@example.com~~']
  ])('avoids a misleading email link in %s', (text, expected) => {
    const markdown = withEditor((editor) => {
      editor.view.pasteText(text)
    }, readMarkdown)
    expect(markdown).toBe(expected)
  })

  it('makes an image from a typed alt text and a pasted url', () => {
    const markdown = withEditor((editor) => {
      type(editor, '![alt](')
      editor.view.pasteText('https://e.com/a.png')
      type(editor, ') first')
    }, readMarkdown)
    expect(markdown).toBe('![alt](https://e.com/a.png) first')
  })

  it('keeps image markdown literal when its alt text has code', () => {
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, ')')
      },
      readMarkdown,
      '![a `b` c](src'
    )
    expect(markdown).toBe('!\\[a `b` c\\](src)')
  })

  it('makes an image after code-marked whitespace', () => {
    expect(typed('`a `![b](src) z')).toBe('``a ``![b](src) z')
    const markdown = withEditor(
      (editor) => {
        editor.commands.setTextSelection(editor.state.doc.content.size - 1)
        type(editor, ')')
      },
      readMarkdown,
      '`a `![b](src'
    )
    expect(markdown).toBe('``a ``![b](src)')
  })

  it('makes an image when only its own alt text or address has a link', () => {
    for (const image of [
      '![logo of www.e.com site](logo.png)',
      '![shot of https://e.com page](img.png)',
      '![mail a@b.com now](img.png)'
    ]) {
      expect(typed(`See ${image} x`)).toBe(`See ${image} x`)
    }
    const afterUrl = withEditor((editor) => {
      editor.view.pasteText('https://e.com/one')
      type(editor, ' ![alt](')
      editor.view.pasteText('https://e.com/two.png')
      type(editor, ') z')
    }, readMarkdown)
    expect(afterUrl).toBe('[https://e.com/one](https://e.com/one) ![alt](https://e.com/two.png) z')
  })

  it('makes an image from a pasted address that was edited, but keeps a link inside its address', () => {
    const editedAddress = withEditor((editor) => {
      type(editor, '![alt](')
      editor.view.pasteText('https://e.com/a.png?size=large')
      const { to } = editor.state.selection
      editor.view.dispatch(editor.state.tr.delete(to - '?size=large'.length, to))
      type(editor, ') z')
    }, readMarkdown)
    expect(editedAddress).toBe('![alt](https://e.com/a.png) z')
    expect(typed('![a]([docs](docs/a.md)) z')).toBe('!\\[a\\]([docs](docs/a.md)) z')
  })

  it('formats text with a link in it that was typed after a pasted url', () => {
    const afterUrl = (text: string): string =>
      withEditor((editor) => {
        editor.view.pasteText('https://e.com/one')
        type(editor, text)
      }, readMarkdown)
    expect(afterUrl(' **see [doc](docs/v.md) x** z')).toBe(
      '[https://e.com/one **see**](https://e.com/one) <strong>[doc](docs/v.md) x</strong> z'
    )
  })

  it('keeps a delimiter in a label that starts with a file path or a bare domain', () => {
    for (const link of ['[docs/a.md \\_old](docs/a.md)', '[e.com \\_old](https://e.com)']) {
      expect(typed(`${link.replace('\\', '')} and user_ x`)).toBe(`${link} and user\\_ x`)
    }
  })

  it('keeps a delimiter in a link label that starts with its url', () => {
    const edited = (source: string, closing: string): string =>
      withEditor(
        (editor) => {
          editor.commands.setTextSelection(editor.state.doc.content.size - 1)
          type(editor, closing)
        },
        readMarkdown,
        source
      )
    expect(edited('[https://e.com *a](https://e.com)', '*')).toBe(
      '[https://e.com \\*a\\*](https://e.com)'
    )
    expect(edited('see [https://e.com *](https://e.com)a', '*')).toBe(
      'see [https://e.com *](https://e.com)a*'
    )
    expect(typed('see [https://e.com *](https://e.com)a* b')).toBe(
      'see [https://e.com *](https://e.com)a* b'
    )
    for (const [mark, escaped] of [
      ['*', '*'],
      ['**', '**'],
      ['~~', '~~'],
      ['_', '\\_'],
      ['__', '\\_\\_']
    ] as const) {
      const label = `https://e.com ${mark}b`
      expect(typed(`see [${label}](https://e.com)a${mark} b`)).toBe(
        `see [https://e.com ${escaped}b](https://e.com)a${escaped} b`
      )
      expect(edited(`see [${label}](https://e.com)a`, mark)).toBe(
        `see [https://e.com ${escaped}b](https://e.com)a${escaped}`
      )
    }
  })

  it('formats a pasted url when the opening delimiter was typed after another link', () => {
    const typedUrl = (mark: string, source: string, before: string, label = ''): string =>
      withEditor(
        (editor) => {
          if (source) {
            editor.commands.setTextSelection(editor.state.doc.content.size - 3)
          } else {
            editor.view.pasteText('https://e.com/one')
          }
          type(editor, `${before}${mark}${label}`)
          editor.view.pasteText('https://e.com/two')
          type(editor, `${mark} z`)
        },
        readMarkdown,
        source
      )
    for (const mark of ['**', '~~']) {
      expect(typedUrl(mark, '', ' and ')).toBe(
        `[https://e.com/one and](https://e.com/one) [${mark}https://e.com/two${mark} z](https://e.com/two)`
      )
    }
    expect(typedUrl('**', '', ' and ', 'see ')).toBe(
      '[https://e.com/one and **see**](https://e.com/one) [<strong>https://e.com/two</strong> z](https://e.com/two)'
    )
    expect(typedUrl('~~', '', ' and ', 'see ')).toBe(
      '[https://e.com/one and ~~see~~](https://e.com/one) [~~https://e.com/two~~ z](https://e.com/two)'
    )
    expect(typedUrl('**', '- [guide](u)', ': ')).toBe(
      '- [guide:](u) [**https://e.com/two** z](https://e.com/two)'
    )
  })

  it('keeps a delimiter that ends a link label', () => {
    expect(typed('see [all *](u)a* b')).toBe('see [all *](u)a* b')
    expect(typed('see [all *](u) and b* c')).toBe('see [all *](u) and b* c')
  })

  it('keeps an opening delimiter at the start of a link label', () => {
    for (const [mark, escaped] of [
      ['*', '\\*'],
      ['**', '\\*\\*'],
      ['_', '\\_'],
      ['__', '\\_\\_'],
      ['~~', '\\~\\~']
    ] as const) {
      const markdown = withEditor(
        (editor) => {
          editor.commands.setTextSelection(editor.state.doc.content.size - 1)
          type(editor, mark)
        },
        readMarkdown,
        `[${mark}a](u)`
      )
      expect(markdown).toBe(`[${escaped}a${escaped}](u)`)
    }
  })
})
