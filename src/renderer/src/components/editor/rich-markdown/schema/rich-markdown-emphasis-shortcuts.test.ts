// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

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
const readFirstBlock = (editor: Editor): unknown => editor.getJSON().content?.[0]?.content

function type(editor: Editor, text: string): void {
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

function readUnderlined(editor: Editor): string {
  let underlined = ''
  editor.state.doc.descendants((node) => {
    if (node.marks.some((mark) => mark.type.name === 'underline')) {
      underlined += node.text ?? ''
    }
  })
  return underlined
}

/** What an underline on `words` saves as, and what is underlined once that is reopened. */
function reopenedUnderline(line: string, words: string): string[] {
  const from = line.indexOf(words) + 1
  const underline = (editor: Editor) =>
    editor
      .chain()
      .setTextSelection({ from, to: from + words.length })
      .toggleUnderline()
      .run()
  const saved = withEditor(underline, readMarkdown, line)
  return [saved, withEditor(() => {}, readUnderlined, saved)]
}

function typed(text: string): string {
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

  it('applies the same rule to pasted text', () => {
    expect(pasted('timeout = 60 * 60 * 24 and a ** b ** c done')).toBe(
      'timeout = 60 * 60 * 24 and a ** b ** c done'
    )
    expect(pasted('a *word* and **strong** here')).toBe('a *word* and **strong** here')
  })

  it('reopens `++` as an underline only where the editor writes one', () => {
    for (const line of [
      'Supports C++14 and C++17 compilers.',
      'Use g++ or clang++, C++/C++11 or `c++` and libstdc++ here.',
      'for (i++, j++) and a[i]++, b[j]++ and the ++i and ++j operators',
      'see ++x and `y++` in [C++ docs](http://localhost/)',
      '支持C++14和C++17，C++和C++11'
    ]) {
      expect(withEditor(() => {}, readUnderlined, line)).toBe('')
      expect(withEditor(() => {}, readMarkdown, line)).toBe(line)
    }
    expect(reopenedUnderline('say brave words now', 'brave words')).toEqual([
      'say ++brave words++ now',
      'brave words'
    ])
    expect(reopenedUnderline('unbelievable', 'believ')).toEqual(['un++believ++able', 'believ'])
    expect(reopenedUnderline('unbelievable luck', 'lievable luck')).toEqual([
      'unbe++lievable luck++',
      'lievable luck'
    ])
    expect(reopenedUnderline('say (yes), ok', '(yes)')).toEqual(['say ++(yes)++, ok', '(yes)'])
    expect(reopenedUnderline('中文下划线中文', '下划线')).toEqual(['中文++下划线++中文', '下划线'])
    expect(reopenedUnderline('grade A+ now', 'A+')).toEqual(['grade ++A+++ now', 'A+'])
  })
})
