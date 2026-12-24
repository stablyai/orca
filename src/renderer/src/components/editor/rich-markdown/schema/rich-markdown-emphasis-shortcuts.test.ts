// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

function withEditor<T>(run: (editor: Editor) => void, read: (editor: Editor) => T): T {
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
    run(editor)
    return read(editor)
  } finally {
    editor.destroy()
    element.remove()
  }
}

const readMarkdown = (editor: Editor): string => editor.getMarkdown().trimEnd()
const readFirstBlock = (editor: Editor): unknown => editor.getJSON().content?.[0]?.content

function type(editor: Editor, text: Iterable<string>): void {
  for (const char of text) {
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(char, from, to)
    const handled = editor.view.someProp('handleTextInput', (handle) =>
      handle(editor.view, from, to, char, insert)
    )
    if (!handled) {
      editor.view.dispatch(insert())
    }
  }
}

function typed(text: Iterable<string>): string {
  return withEditor((editor) => type(editor, text), readMarkdown)
}

function pasted(text: string): string {
  return withEditor((editor) => {
    editor.view.pasteText(text)
  }, readMarkdown)
}

describe('rich markdown emphasis shortcuts', () => {
  it('keeps spaced operators as typed', () => {
    for (const line of [
      'timeout = 60 * 60 * 24 seconds',
      'area = w * h and volume = w * h * d',
      'power a ** b ** c here',
      'join x _ y _ z and p __ q __ r here',
      'gap p ~~ q ~~ r here',
      'x *a * y',
      'x * a* y',
      'x*a*'
    ]) {
      const block = withEditor((editor) => type(editor, line), readFirstBlock)
      expect(block).toEqual([{ type: 'text', text: line }])
    }
  })

  it('still turns delimiters that touch the text into marks', () => {
    expect(typed('a *word* and **strong** and ~~gone~~ here')).toBe(
      'a *word* and **strong** and ~~gone~~ here'
    )
    expect(typed('a _word_ and __strong__ here')).toBe('a *word* and **strong** here')
    expect(typed('two words *stay italic* here')).toBe('two words *stay italic* here')
  })

  it('makes typed links that end where they were closed, and leaves indexed calls alone', () => {
    const line = 'See [`run`](https://example.com/a_(b)) or [the guide](docs/guide.md) first'
    expect(typed(line)).toBe(line)
    expect(typed('**[guide](docs/guide.md)** first')).toBe('[**guide**](docs/guide.md) first')
    expect(typed('call fn[0](a) first')).toBe('call fn\\[0\\](a) first')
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

  it('applies the same rule to pasted text', () => {
    expect(pasted('timeout = 60 * 60 * 24 and a ** b ** c done')).toBe(
      'timeout = 60 * 60 * 24 and a ** b ** c done'
    )
    expect(pasted('a *word* and **strong** here')).toBe('a *word* and **strong** here')
  })
})
