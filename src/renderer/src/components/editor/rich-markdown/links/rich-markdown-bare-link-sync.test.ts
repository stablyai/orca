// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function withEditor(source: string, act: (editor: Editor) => void): string {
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
    act(editor)
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
    element.remove()
  }
}

/** Select `target`, delete it, then type `text` one character per transaction. */
function retype(editor: Editor, target: string, text: string): void {
  let from = -1
  editor.state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(target) ?? -1
    if (index !== -1) {
      from = pos + index
    }
  })
  editor.commands.setTextSelection({ from, to: from + target.length })
  editor.view.dispatch(editor.state.tr.deleteSelection())
  for (const char of text) {
    editor.view.dispatch(editor.state.tr.insertText(char))
  }
}

const edited = (source: string, target: string, text: string): string =>
  withEditor(source, (editor) => retype(editor, target, text))

const link = (url: string): string => `[${url}](${url})`

describe('editing a bare URL', () => {
  it.each([
    [
      'middle',
      'Open http://localhost:3000/app now',
      '3000',
      '8080',
      `Open ${link('http://localhost:8080/app')} now`
    ],
    [
      'email',
      'Mail me@old.com please',
      'old',
      'new',
      'Mail [me@new.com](mailto:me@new.com) please'
    ],
    [
      'extension after a dot',
      'See https://e.com/a',
      'a',
      'a.html',
      `See ${link('https://e.com/a.html')}`
    ],
    [
      'whole host',
      'See https://old.com/a_b ok',
      'old.com',
      'new.com',
      `See ${link('https://new.com/a_b')} ok`
    ],
    [
      'host without a scheme',
      'See www.old.com/a ok',
      'old.com',
      'new.com',
      'See [www.new.com/a](http://www.new.com/a) ok'
    ],
    [
      'whole URL',
      'See https://e.com/a ok',
      'https://e.com/a',
      'https://n.com/b ',
      `See ${link('https://n.com/b')}  ok`
    ],
    [
      'sentence punctuation',
      'See https://e.com/a',
      'a',
      'a. Ok',
      `See ${link('https://e.com/a')}. Ok`
    ]
  ])('moves the destination with the text: %s', (_name, source, target, text, expected) => {
    expect(edited(source, target, text)).toBe(expected)
  })

  it('drops the old destination once the text is no longer a URL', () => {
    expect(edited('See https://e.com/a ok', 'https://e.com/a', 'the docs')).toBe('See the docs ok')
  })

  it('keeps the destination of links whose text is not their URL', () => {
    expect(edited('See [docs v1](https://e.com/v1) ok', 'v1', 'v2')).toBe(
      'See [docs v2](https://e.com/v1) ok'
    )
    expect(edited('See [https://a.com/x](https://b.com/x) ok', 'x', 'y')).toBe(
      'See [https://a.com/y](https://b.com/x) ok'
    )
  })

  it('keeps a label that ends with its URL whole', () => {
    expect(edited('[docs https://e.com/a](https://e.com/a)', 'docs', 'guide')).toBe(
      '[guide https://e.com/a](https://e.com/a)'
    )
  })

  it('keeps text the author left outside the link outside it', () => {
    const source = 'Read <https://e.com/v1>/guide now'
    expect(edited(source, 'guide', 'intro')).toBe(`Read ${link('https://e.com/v1')}/intro now`)
    expect(edited(source, 'v1', 'v2')).toBe(`Read ${link('https://e.com/v2')}/guide now`)
  })

  it('leaves reloaded content alone', () => {
    const reloaded = 'See [https://e.com/v2](https://e.com/v1) ok'
    expect(
      withEditor('See https://e.com/v1 ok', (editor) => {
        editor.commands.setContent(reloaded, { contentType: 'markdown', emitUpdate: false })
      })
    ).toBe(reloaded)
  })

  it('restores a labelled link on undo', () => {
    const source = 'See [https://x.com/a](https://e.com/a) ok'
    expect(
      withEditor(source, (editor) => {
        retype(editor, 'x.com', 'e.com')
        while (editor.can().undo()) {
          editor.commands.undo()
        }
      })
    ).toBe(source)
  })

  it('keeps a labelled link pasted over its own URL', () => {
    expect(
      withEditor('See https://e.com/a ok', (editor) => {
        editor.commands.setTextSelection({ from: 5, to: 20 })
        editor.view.pasteHTML('<a href="https://e.com/a">the docs</a>')
      })
    ).toBe('See [the docs](https://e.com/a) ok')
  })

  it('does not absorb a neighbouring link', () => {
    expect(edited('https://e.com/a [docs](https://d.com)', ' ', '')).toContain(
      '[docs](https://d.com)'
    )
    // The same destination puts both links in one text node.
    expect(edited('https://e.com/a [docs](https://e.com/a)', ' ', '')).toBe(
      '[https://e.com/adocs](https://e.com/a)'
    )
  })
})
