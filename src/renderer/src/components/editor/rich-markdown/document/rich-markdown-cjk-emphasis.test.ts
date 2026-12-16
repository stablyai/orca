import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'

function load(source: string): { marked: string[]; saved: string; reloaded: string } {
  const read = (markdown: string) =>
    new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: markdown,
      contentType: 'markdown'
    })
  const editor = read(source)
  try {
    const marked: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.isText && node.marks.length > 0) {
        marked.push(`${node.marks.map((mark) => mark.type.name).join('+')}:${node.text}`)
      }
    })
    const saved = editor.getMarkdown()
    const again = read(saved)
    try {
      return { marked, saved, reloaded: again.getMarkdown() }
    } finally {
      again.destroy()
    }
  } finally {
    editor.destroy()
  }
}

it.each([
  ['**注意：**文字', ['bold:注意：']],
  ['これは**「強調」**です', ['bold:「強調」']],
  ['**「甲」**和**「乙」**的**丙**', ['bold:「甲」', 'bold:「乙」', 'bold:丙']],
  ['한국어**(강조)**입니다', ['bold:(강조)']],
  ['*注意：*文字', ['italic:注意：']],
  ['**注意**API', ['bold:注意']],
  ['注意：**不**要删除', ['bold:不']],
  ['「*甲*です', ['italic:甲']],
  ['𠀀**「甲」**文', ['bold:「甲」']],
  ['𠀀*「甲」*文', ['italic:「甲」']]
])('keeps CJK emphasis beside punctuation in %s', (source, marked) => {
  expect(load(source)).toEqual({ marked, saved: source, reloaded: source })
})
