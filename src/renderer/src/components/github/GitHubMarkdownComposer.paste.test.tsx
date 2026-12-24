// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { TiptapEditorHTMLElement } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GitHubMarkdownComposer } from './GitHubMarkdownComposer'

vi.mock('@/lib/keyboard/shortcut-platform', () => ({ getShortcutPlatform: () => 'darwin' }))

beforeEach(() =>
  vi.stubGlobal('api', {
    ui: { setMarkdownEditorFocused: vi.fn(), onRichMarkdownContextCommand: () => vi.fn() }
  })
)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function pasteText(text: string, plain: boolean, value = '', selectFrom = 0) {
  const onChange = vi.fn<(value: string) => void>()
  const { container } = render(
    <GitHubMarkdownComposer value={value} onChange={onChange} placeholder="Comment" />
  )
  await act(async () => {})
  const editor = container.querySelector<TiptapEditorHTMLElement>('.ProseMirror')!
  if (selectFrom > 0) {
    act(() => {
      editor.editor?.commands.setTextSelection({ from: selectFrom, to: Infinity })
    })
  }
  fireEvent.keyDown(editor, { key: 'v', keyCode: 86, shiftKey: plain })
  fireEvent.paste(editor, {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [] }
  })
  return onChange.mock.calls.at(-1)?.[0]
}

it('keeps pasted Markdown, and shows it as typed when pasted as plain text', async () => {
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

  expect(await pasteText(markdown, false)).toBe(markdown)
  expect(await pasteText('## Plan\n- x', true)).toBe('\\## Plan\n\n\\- x')
})

it.each([
  [
    'a list item the editor cannot hold',
    '- a\n- ```\n  x\n  ```',
    '\\- a\n\n\\- ```\n\n  x\n\n  \\`\\`\\`'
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
    '\\- \\[ \\] x\n\n  | A | B |\n\n  |---|---|\n\n  | 1 | 2 | 3 |'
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
    '| Field | Type |\n\n| --- | --- |\n\n| a | `string | null` |\n\n\\## Next section'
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
  ['a tab-indented line of a task', '- [ ] a\n\tnote', '\\- \\[ \\] a\n\n\tnote'],
  ['a lone code fence', '```', '\\`\\`\\`'],
  ['a quote that starts with a list', '> - a\n> - b\n\nmy reply', '> - a\n> - b\n\nmy reply']
])('loses no text when pasting %s', async (_name, text, expected) => {
  expect(await pasteText(text, false)).toBe(expected)
})

it('keeps a pasted table when the selection runs from a table cell to the text below', async () => {
  const table = '| A | B |\n| --- | --- |\n| 1 | 2 |'
  const firstCell = 4
  expect(
    await pasteText(`intro\n\n${table}\n\nend`, false, `${table}\n\nold text`, firstCell)
  ).toContain('intro<br>\\| A \\| B \\|<br>\\| --- \\| --- \\|<br>\\| 1 \\| 2 \\|<br>end')
})
