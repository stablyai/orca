// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

function savedAfter(edit: (view: Editor['view']) => void): string {
  const element = document.createElement('div')
  const extensions = createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() })
  const editor = new Editor({ element, extensions, content: '', contentType: 'markdown' })
  try {
    edit(editor.view)
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

function savedAfterTyping(text: string): string {
  return savedAfter((view) => {
    for (const char of text) {
      const { from, to } = view.state.selection
      const insert = () => view.state.tr.insertText(char, from, to)
      const handled = view.someProp('handleTextInput', (handle) =>
        handle(view, from, to, char, insert)
      )
      if (!handled) {
        view.dispatch(insert())
      }
    }
  })
}

function savedAfterPasting(text: string): string {
  return savedAfter((view) => view.pasteText(text))
}

it('saves `**` and `~~` typed after CJK text as typed, without escaping or dropping any', () => {
  for (const line of [
    '请**不要**删除：**旧接口**。',
    'これは~~古い~~です',
    '이것은**중요**합니다',
    '用`变量**2**`表示，参数**kwargs`a**b`'
  ]) {
    expect(savedAfterTyping(line)).toBe(line)
    expect(savedAfterPasting(line)).toBe(line)
  }
  expect(savedAfterTyping('见 https://a.com/中**x** 吧')).toContain('](https://a.com/中**x**)')
})

it('never marks the words between two pairs when an earlier pair stays text', () => {
  for (const line of [
    '使用React**组件**进行**处理**数据',
    '共3**个**文件**夹**',
    '请**注意：**这里**重要**',
    '请**不要（重要）**删除**旧接口**',
    '请~~注意：~~这里~~重要~~',
    '原价~~100~200元~~现价~~50元~~起',
    '姓名李**，请**核对**后**提交**',
    '2 ** 3 等于**八**而**不是**六'
  ]) {
    const literal = line.replace(/[*~]/g, '\\$&')
    expect(savedAfterTyping(line)).toBe(literal)
    expect(savedAfterPasting(line)).toBe(literal)
  }
  const starsInCode = '用`a**b`时，请**注意**和**重启**'
  expect(savedAfterTyping(starsInCode)).toBe(starsInCode)
  expect(savedAfterPasting(starsInCode)).toBe(starsInCode)
  const starsEndCode = '用`变量**`和**重要**的'
  expect(savedAfterTyping(starsEndCode)).toBe(starsEndCode)
  expect(savedAfterPasting(starsEndCode)).toBe('用`变量**`和\\*\\*重要\\*\\*的')
})
