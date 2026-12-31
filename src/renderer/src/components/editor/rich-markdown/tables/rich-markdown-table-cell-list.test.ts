import { Editor, type JSONContent } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

const text = (value: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text: value }]
})
const list = (type: string, item: string, values: string[]): JSONContent => ({
  type,
  content: values.map((value) => ({ type: item, content: [text(value)] }))
})

function saveCell(content: JSONContent[]): string {
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [text('h')] }] },
            { type: 'tableRow', content: [{ type: 'tableCell', content }] }
          ]
        }
      ]
    }
  })
  try {
    return editor
      .getMarkdown()
      .trim()
      .split('\n')[2]
      .replace(/^\| | *\|$/g, '')
  } finally {
    editor.destroy()
  }
}

// What pasting text and a list into one cell produces.
it('keeps list markers and one line per item next to other text in a table cell', () => {
  expect(saveCell([text('Steps:'), list('orderedList', 'listItem', ['build', 'push'])])).toBe(
    'Steps:<br>1. build<br>2. push'
  )
  expect(saveCell([list('bulletList', 'listItem', ['a', 'b']), text('after')])).toBe(
    '- a<br>- b<br>after'
  )
  expect(saveCell([text('Todo'), list('taskList', 'taskItem', ['a', 'b'])])).toBe(
    'Todo<br>- [ ] a<br>- [ ] b'
  )
})
