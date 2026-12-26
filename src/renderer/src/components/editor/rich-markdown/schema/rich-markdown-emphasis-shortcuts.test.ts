// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

function savedAfterTyping(text: string): string {
  const element = document.createElement('div')
  const extensions = createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() })
  const editor = new Editor({ element, extensions, content: '', contentType: 'markdown' })
  try {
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
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

it('saves `**` and `~~` typed after CJK text as typed, without escaping or dropping any', () => {
  for (const line of [
    '请**不要**删除：**旧接口**。',
    'これは~~古い~~です',
    '이것은**중요**합니다',
    '用`变量**2**`表示，参数**kwargs`a**b`'
  ]) {
    expect(savedAfterTyping(line)).toBe(line)
  }
  expect(savedAfterTyping('见 https://a.com/中**x** 吧')).toContain('](https://a.com/中**x**)')
})
