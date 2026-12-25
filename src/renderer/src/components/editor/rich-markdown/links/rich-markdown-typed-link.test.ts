// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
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
    expect(typed('See [the docs](https://example.com/guide) for the flag.')).toBe(
      'See [the docs](https://example.com/guide) for the flag.'
    )
    expect(typed('**[guide](docs/guide.md)** first')).toBe('[**guide**](docs/guide.md) first')
  })

  it('keeps typed text that a link rule would drop, and a snippet inserted in one go', () => {
    expect(typed('call fn[0](a) first')).toBe('call fn\\[0\\](a) first')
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

  it.each([
    ['- [_id](docs/id.md): `user_id` field', '- [\\_id](docs/id.md): `user_id` field'],
    [
      '- [_id](docs/id.md): see https://e.com/user_id now',
      '- [\\_id](docs/id.md): see [https://e.com/user_id](https://e.com/user_id) now'
    ],
    [
      '- [_app.tsx](src/_app.tsx) and [_document.tsx](src/_document.tsx) here',
      '- [\\_app.tsx](src/_app.tsx) and [\\_document.tsx](src/_document.tsx) here'
    ],
    ['- [*.md](docs/) and `a*b` c', '- [*.md](docs/) and `a*b` c'],
    ['see [*](u)a* b', 'see [*](u)a* b'],
    ['see [~~old~~](docs/a.md) and ~~new~~ now', 'see [\\~\\~old\\~\\~](docs/a.md) and ~~new~~ now']
  ])('keeps %j safe from delimiter pairing across links and code', (line, saved) => {
    expect(typed(line)).toBe(saved)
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
})
