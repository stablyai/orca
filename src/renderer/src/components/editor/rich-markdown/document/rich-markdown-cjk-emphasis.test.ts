import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'

function readBold(source: string): { bold: string[]; text: string; saved: string } {
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: source,
    contentType: 'markdown'
  })
  try {
    const bold: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === 'bold')) {
        bold.push(node.text ?? '')
      }
    })
    return { bold, text: editor.state.doc.textContent, saved: editor.getMarkdown() }
  } finally {
    editor.destroy()
  }
}

it.each([
  ['**注意：**文字', ['注意：'], '注意：文字'],
  ['これは**「強調」**です', ['「強調」'], 'これは「強調」です'],
  ['**「甲」**和**「乙」**的**「丙」**', ['「甲」', '「乙」', '「丙」'], '「甲」和「乙」的「丙」']
])('reads bold in %s', (source, bold, text) => {
  expect(readBold(source)).toEqual({ bold, text, saved: source })
})
