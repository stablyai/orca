// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { createRef } from 'react'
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

/** Renders the composer once its rich editor, if it shows one, has taken over `body`. */
async function openComposer(body: string, onChange: (value: string) => void) {
  const mergedMarkdownRef = createRef<() => string>()
  const { container } = render(
    <GitHubMarkdownComposer
      value={body}
      onChange={onChange}
      placeholder="Description"
      mergedMarkdownRef={mergedMarkdownRef}
    />
  )
  await act(async () => {})
  const rich = container.querySelector<HTMLElement & { editor: Editor }>('.ProseMirror')
  if (rich && !rich.editor.isInitialized) {
    await act(() => new Promise<void>((resolve) => rich.editor.on('create', () => resolve())))
  }
  return { mergedMarkdownRef, rich, textarea: container.querySelector('textarea') }
}

/** Types `typed` at the start of whichever surface the composer shows; returns the text it would save. */
async function typeAtStart(body: string, typed: string) {
  const onChange = vi.fn<(value: string) => void>()
  const { mergedMarkdownRef, rich, textarea } = await openComposer(body, onChange)
  const changedOnOpen = onChange.mock.calls.length > 0
  act(() => {
    if (textarea) {
      fireEvent.change(textarea, { target: { value: typed + body } })
    } else {
      rich?.editor.commands.insertContentAt(1, typed)
    }
  })
  const value = mergedMarkdownRef.current?.() ?? onChange.mock.calls.at(-1)?.[0]
  return { value, changedOnOpen, textarea, rich }
}

it('keeps footnotes intact when a description with them is edited', async () => {
  const body = 'A bounded[^1] change.\n\n[^1]: Limited to the composer.'
  const { value } = await typeAtStart(body, 'Now ')

  expect(value).toBe(`Now ${body}`)
})

it.each([
  [
    'with an inline-code label and the URL on the next line',
    'Adds [`parse`].\n\n[`parse`]:\n  https://example.com/parse'
  ],
  ['with no space after the colon', 'Adds [parse].\n\n[parse]:https://example.com/parse']
])('keeps a link definition %s when a description is edited', async (_name, body) => {
  const { value } = await typeAtStart(body, 'Now ')

  expect(value).toBe(`Now ${body}`)
})

// GitHub has no front matter: the rich editor would rewrite a footnote inside a leading `---` block too.
it('keeps footnotes intact inside a leading --- block', async () => {
  const body = '---\nText[^1].\n\n[^1]: note\n---\nBody'
  const { value, textarea } = await typeAtStart(body, 'Now ')

  expect(textarea).not.toBeNull()
  expect(value).toBe(`Now ${body}`)
})

it('still edits a plain description in the rich editor', async () => {
  const { value, textarea, rich } = await typeAtStart('A **plain** description.', 'Now ')

  expect(textarea).toBeNull()
  expect(rich).not.toBeNull()
  expect(value).toBe('Now A **plain** description.')
})

it('changes only the edited line of a description', async () => {
  const body = [
    'Browser: Firefox',
    'Error: profile[0].first_name',
    '',
    '<!-- List the steps',
    'to reproduce -->',
    '',
    '1. ```bash',
    '   curl -X POST https://example.com/v1 \\',
    '     -d @profile.json',
    '   ```',
    '2. Look at the answer',
    ''
  ].join('\r\n')
  const { value, changedOnOpen, rich } = await typeAtStart(body, 'My ')

  expect(rich).not.toBeNull()
  expect(changedOnOpen).toBe(false)
  expect(value).toBe(`My ${body}`)
})

function endOfText(editor: Editor, text: string): number {
  let end = -1
  editor.state.doc.descendants((node, position) => {
    if (node.isTextblock && node.textContent === text) {
      end = position + 1 + node.content.size
    }
  })
  return end
}

function deleteLine(editor: Editor, text: string): void {
  const end = endOfText(editor, text)
  editor.commands.deleteRange({ from: end - text.length - 1, to: end + 1 })
}

function addItemAfter(editor: Editor, text: string, itemType: string): void {
  editor.chain().setTextSelection(endOfText(editor, text)).splitListItem(itemType).run()
  editor.commands.insertContent('NEW')
}

it.each<[string, string, (editor: Editor) => void, string]>([
  [
    'keeps the blank line after a paragraph whose last line is deleted',
    'Browser: Firefox\nOS: Linux\nVersion: 1\n\nIt crashes when I click.\n',
    (editor) => deleteLine(editor, 'Version: 1'),
    'Browser: Firefox\nOS: Linux\n\nIt crashes when I click.\n'
  ],
  [
    'keeps the blank line inside a quote',
    '> A\n> B\n>\n> C\n',
    (editor) => deleteLine(editor, 'B'),
    '> A\n>\n> C\n'
  ],
  [
    'gives a new task the marker of its list',
    '* [ ] a\n* [x] b\n',
    (editor) => addItemAfter(editor, 'a', 'taskItem'),
    '* [ ] a\n* [ ] NEW\n* [x] b\n'
  ],
  [
    'gives a new numbered item the marker of its list',
    '1) a\n2) b\n3) c',
    (editor) => addItemAfter(editor, 'a', 'listItem'),
    '1) a\n2) NEW\n3) b\n4) c'
  ]
])('%s', async (_name, body, edit, saved) => {
  const { mergedMarkdownRef, rich } = await openComposer(body, vi.fn())
  act(() => edit(rich!.editor))

  expect(mergedMarkdownRef.current?.()).toBe(saved)
})

it('submits once when the source composer sits inside a form that also handles the shortcut', async () => {
  const submit = vi.fn()
  const surroundingSubmit = vi.fn()
  const { container } = render(
    <div onKeyDown={surroundingSubmit}>
      <GitHubMarkdownComposer
        value={'Text[^1].\n\n[^1]: note'}
        onChange={vi.fn()}
        placeholder="Description"
        onSubmitShortcut={submit}
      />
    </div>
  )
  await act(async () => {})
  const textarea = container.querySelector('textarea')

  expect(textarea).not.toBeNull()
  fireEvent.keyDown(textarea!, { key: 'Enter', metaKey: true })

  expect(submit).toHaveBeenCalledTimes(1)
  expect(surroundingSubmit).not.toHaveBeenCalled()
})
