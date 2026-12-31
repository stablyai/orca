// @vitest-environment happy-dom
import { fireEvent, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { useRichMarkdownSourcePaste } from '@/components/editor/rich-markdown/clipboard/rich-markdown-source-paste'
import { createGitHubComposerExtensions } from './github-composer-extensions'

function pasteText(text: string, plain: boolean, value = '', selectFrom = 0): string {
  const codec = createRichMarkdownEditorCodec()
  const { result, unmount } = renderHook(() => useRichMarkdownSourcePaste(codec, { current: null }))
  const editor: Editor = new Editor({
    extensions: createGitHubComposerExtensions(codec),
    content: encodeRawMarkdownHtmlForRichEditor(value, codec),
    contentType: 'markdown',
    editorProps: {
      ...result.current.editorProps,
      handlePaste: (view, event) => result.current.handlePaste(editor, view, event)
    }
  })
  try {
    if (selectFrom > 0) {
      editor.commands.setTextSelection({ from: selectFrom, to: Infinity })
    }
    fireEvent.keyDown(editor.view.dom, { key: 'v', keyCode: 86, shiftKey: plain })
    fireEvent.paste(editor.view.dom, {
      clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [] }
    })
    return editor.getMarkdown()
  } finally {
    editor.destroy()
    unmount()
  }
}

it('keeps pasted Markdown, and shows it as typed when pasted as plain text', () => {
  const markdown = [
    '## Plan',
    '',
    '- **keep `old_field`**',
    '  - drop it in v3',
    '',
    '1. press **Save**, see [the docs](https://example.com/a_b)',
    '2. a \\*literal\\* star',
    '',
    '```diff',
    '+ added',
    '- removed',
    '```',
    '',
    '- [x] tests',
    '',
    'Fixes #7',
    'Closes #8'
  ].join('\n')

  expect(pasteText(markdown, false)).toBe(markdown)
  expect(pasteText('## Plan\n- x', true)).toBe('\\## Plan\n\n\\- x')
})

it.each([
  [
    'a list item that starts with a code block',
    '- a\n- ```\n  x\n  ```',
    '- a\n- \n  ```\n  x\n  ```'
  ],
  [
    'lines that read as link definitions',
    'Run:\n- step one\n\n[ERROR]: timeout',
    'Run:\n\n\\- step one\n\n\\[ERROR\\]: timeout'
  ],
  ['a link definition inside a list', '- [ERROR]: timeout', '\\- \\[ERROR\\]: timeout'],
  [
    'a numbered step that starts with code',
    '1. ```bash\n   npm i\n   ```\n2. Look',
    '1. \n   ```bash\n   npm i\n   ```\n2. Look'
  ],
  [
    'a table row with more cells than its header',
    '| Flag | Use |\n| --- | --- |\n| -a | reads a|b pairs |',
    '| Flag | Use |\n\n| --- | --- |\n\n| -a | reads a|b pairs |'
  ],
  [
    'such a table inside a task',
    '- [ ] x\n\n  | A | B |\n  |---|---|\n  | 1 | 2 | 3 |',
    '\\- [ ] x\n\n  | A | B |\n\n  |---|---|\n\n  | 1 | 2 | 3 |'
  ],
  [
    'a tag GitHub would remove',
    '- git checkout <branch>\n- <b>x</b><br>`git <x>`',
    '- git checkout &lt;branch&gt;\n- <b>x</b><br>`git <x>`'
  ],
  [
    'a tag in indented code',
    '## Steps\n\n    git checkout <branch>',
    '\\## Steps\n\n    git checkout &lt;branch&gt;'
  ],
  [
    'a heading right after a table with a pipe in code',
    '| Field | Type |\n| --- | --- |\n| a | `string | null` |\n## Next section',
    '\n| Field | Type             |\n| ----- | ---------------- |\n| a     | `string \\| null` |\n\n\n## Next section'
  ],
  [
    'the ++ of C++ and of code',
    '- C++20 needs `g++-13` and `make`',
    '- C++20 needs `g++-13` and `make`'
  ],
  [
    'numbered steps inside a bullet of a numbered list',
    '1. **a**\n   - b\n     1. c\n2. [x] d',
    '1\\. **a**\n\n   \\- b\n\n     1. c\n\n2\\. [x] d'
  ],
  [
    'numbered lines of a code block in a numbered list',
    '1. a\n   ```\n   1. x\n   ```\n2. b',
    '1\\. a\n\n   \\`\\`\\`\n\n   1\\. x\n\n   \\`\\`\\`\n\n2\\. b'
  ],
  ['a tab-indented line of a task', '- [ ] a\n\tnote', '\\- [ ] a\n\n\tnote'],
  ['a lone code fence', '```', '\\`\\`\\`'],
  ['a quote that starts with a list', '> - a\n> - b\n\nmy reply', '> - a\n> - b\n\nmy reply']
])('loses no text when pasting %s', (_name, text, expected) => {
  expect(pasteText(text, false)).toBe(expected)
})

it('keeps a pasted table when the selection runs from a table cell to the text below', () => {
  const table = '| A | B |\n| --- | --- |\n| 1 | 2 |'
  const firstCell = 4
  expect(pasteText(`intro\n\n${table}\n\nend`, false, `${table}\n\nold text`, firstCell)).toContain(
    'intro<br>\\| A \\| B \\|<br>\\| --- \\| --- \\|<br>\\| 1 \\| 2 \\|<br>end'
  )
})

it('keeps the tick of the first task pasted from a task to the text below', () => {
  const secondTask = 9
  expect(pasteText('- [x] c\n- [ ] d', false, '- [ ] aa\n- [ ] bb\n\nend', secondTask)).toBe(
    '- [ ] aa\n- [x] c\n- [ ] d'
  )
})

it('keeps the ticks of tasks pasted over the second paragraph of a task', () => {
  const secondParagraph = 7
  expect(pasteText('1. [x] pp\n2. [ ] qq', false, '- [x] aa\n\n  more', secondParagraph)).toBe(
    '- [x] aa\n  1. [x] pp\n  2. [ ] qq'
  )
})
