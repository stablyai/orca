// @vitest-environment happy-dom
import { createRef, type RefObject } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import {
  markdownFormatEdit,
  markdownTableInsert,
  type MarkdownFormatCommand,
  type MarkdownFormatEdit
} from './native-chat-markdown-format'
import { NativeChatMarkdownToolbar } from './NativeChatMarkdownToolbar'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'

// The real picker is a large lazy chunk; the button only needs the emoji it reports.
vi.mock('./NativeChatMarkdownEmojiPanel', () => ({
  NativeChatMarkdownEmojiPanel: ({ onPick }: { onPick: (emoji: string) => void }) => (
    <button type="button" onClick={() => onPick('🎉')}>
      party
    </button>
  )
}))

afterEach(cleanup)

const noop = (): void => {}

// The toolbar over the real editor and the composer's real key handling.
function Composer({
  inputRef,
  text
}: {
  inputRef: RefObject<NativeChatComposerInput | null>
  text: string
}): React.JSX.Element {
  const onKeyDown = useNativeChatComposerKeyDown({
    inputRef,
    autocomplete: { mode: 'none' },
    mentionFiles: { files: [], loading: false, failed: false },
    completeMention: noop,
    activeSuggestion: 0,
    draft: text,
    isComposing: () => false,
    completePickerItem: noop,
    dispatchPickerCommand: noop,
    dismissPicker: noop,
    interrupt: undefined,
    send: noop,
    setActiveSuggestion: noop,
    setDraft: noop,
    setCaret: noop
  })
  return (
    <>
      <NativeChatPromptEditor
        inputRef={inputRef}
        initialValue={text}
        disabled={false}
        placeholder="Message"
        onChange={noop}
        onSelect={noop}
        onKeyDownCapture={onKeyDown}
      />
      <NativeChatMarkdownToolbar inputRef={inputRef} disabled={false} />
    </>
  )
}

function setup(text: string, start: number, end = start) {
  const inputRef = createRef<NativeChatComposerInput>()
  render(<Composer inputRef={inputRef} text={text} />)
  const input = inputRef.current!
  act(() => input.setSelectionRange(start, end))
  return input
}

function click(name: string): void {
  act(() => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

async function press(role: 'button' | 'menuitem', name: string, key: string): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole(role, { name }), { key })
  })
}

async function select(role: 'menuitem' | 'menuitemradio', name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole(role, { name }))
  })
}

const openMenu = (): Promise<void> => press('button', 'More formatting', 'Enter')

async function choose(...path: string[]): Promise<void> {
  await openMenu()
  for (const submenu of path.slice(0, -1)) {
    await press('menuitem', submenu, 'ArrowRight')
  }
  const last = path.at(-1)!
  await select(screen.queryByRole('menuitem', { name: last }) ? 'menuitem' : 'menuitemradio', last)
}

function expected(
  text: string,
  start: number,
  end: number,
  command: MarkdownFormatCommand
): { value: string; edit: MarkdownFormatEdit } {
  const edit = markdownFormatEdit(text, start, end, command)
  return { value: text.slice(0, edit.from) + edit.insert + text.slice(edit.to), edit }
}

function expectCommand(
  input: NativeChatComposerInput,
  text: string,
  start: number,
  end: number,
  command: MarkdownFormatCommand
): void {
  const { value, edit } = expected(text, start, end, command)
  expect(input.value).toBe(value)
  expect([input.selectionStart, input.selectionEnd]).toEqual([
    edit.selectionStart,
    edit.selectionEnd
  ])
}

// The menu or popover hands focus back a tick after it closes.
const messageBoxFocused = (): Promise<void> =>
  waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox')))

const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |'

describe('toolbar buttons over the editor', () => {
  it.each<[string, MarkdownFormatCommand, string, number, number]>([
    ['Bold', 'bold', 'say hi', 4, 6],
    ['Italic', 'italic', 'say hi', 4, 6],
    ['Strikethrough', 'strike', 'say hi', 4, 6],
    ['Bulleted list', 'bulletList', 'a\nb', 0, 3],
    ['Numbered list', 'numberedList', 'a\nb', 0, 3],
    ['Task list', 'taskList', 'a\nb', 0, 3],
    ['Quote', 'quote', 'a\nb', 0, 3],
    ['Link', 'link', 'see docs', 4, 8],
    ['Link', 'link', '', 0, 0],
    ['Code block', 'codeBlock', 'x = 1\ny = 2', 0, 11],
    ['Code block', 'codeBlock', '', 0, 0],
    ['Code block', 'codeBlock', 'abc', 3, 3]
  ])('%s writes the %s source for %j', (label, command, text, start, end) => {
    const input = setup(text, start, end)
    click(label)
    expectCommand(input, text, start, end, command)
  })

  it.each<[string[], MarkdownFormatCommand, string, number]>([
    [['Text style', 'Heading 1'], 'heading1', 'title', 2],
    [['Text style', 'Paragraph'], 'paragraph', '## title', 5],
    [['Inline code'], 'inlineCode', 'abc', 3],
    [['Clear all formatting'], 'clearFormatting', 'abc', 3],
    [['Insert horizontal rule'], 'horizontalRule', 'abc', 3],
    [['Insert horizontal rule'], 'horizontalRule', 'abc\n', 4],
    [['Insert column or row', 'Insert row below'], 'tableInsertRowBelow', TABLE, 2],
    [['Insert column or row', 'Insert column to the right'], 'tableInsertColumnRight', TABLE, 2],
    [['Delete column, row, or table', 'Delete row'], 'tableDeleteRow', TABLE, TABLE.length - 2],
    [['Delete column, row, or table', 'Delete table'], 'tableDelete', TABLE, 2]
  ])('menu %j edits the source', async (path, command, text, at) => {
    const input = setup(text, at)
    await choose(...path)
    expectCommand(input, text, at, at, command)
    await messageBoxFocused()
  })

  it('inserts the table size picked in the grid', async () => {
    const input = setup('abc', 3)
    await choose('Insert table', 'Insert 3x4 table')
    const edit = markdownTableInsert('abc', 3, 3, 3, 4)
    expect(input.value).toBe(`abc${edit.insert}`)
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('Column 1')
  })

  it('moves through the table grid by cell and names the size', async () => {
    setup('', 0)
    await openMenu()
    await press('menuitem', 'Insert table', 'ArrowRight')
    await press('menuitem', 'Insert 1x1 table', 'ArrowRight')
    await press('menuitem', 'Insert 2x1 table', 'ArrowDown')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Insert 2x2 table')
    expect(screen.getByText('Insert 2x2 table')).toBeTruthy()
  })

  it('checks the current text style and keeps it when picked again', async () => {
    const input = setup('## title', 5)
    await openMenu()
    await press('menuitem', 'Text style', 'ArrowRight')
    const current = screen.getByRole('menuitemradio', { name: 'Heading 2' })
    expect(current.getAttribute('aria-checked')).toBe('true')
    await select('menuitemradio', 'Heading 2')
    expect(input.value).toBe('## title')
  })

  it('offers table row and column commands only inside a table', async () => {
    setup('abc', 1)
    await openMenu()
    await press('menuitem', 'Delete column, row, or table', 'ArrowRight')
    const item = screen.getByRole('menuitem', { name: 'Delete table' })
    expect(item.getAttribute('aria-disabled')).toBe('true')
  })

  it('indents and outdents the list item at the caret', async () => {
    const input = setup('1. a\n2. b', 9)
    await choose('Increase indent')
    expect(input.value).toBe('1. a\n   1. b')
    await choose('Decrease indent')
    expect(input.value).toBe('1. a\n2. b')
  })

  it('undoes and redoes a toolbar edit', async () => {
    const input = setup('say hi', 4, 6)
    click('Bold')
    await choose('Undo')
    expect(input.value).toBe('say hi')
    await choose('Redo')
    expect(input.value).toBe('say **hi**')
  })

  it('inserts a picked emoji at the caret and returns to the message box', async () => {
    const input = setup('hi ', 3)
    await act(async () => click('Emoji'))
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'party' }))
    })
    expect(input.value).toBe('hi 🎉')
    await messageBoxFocused()
  })
})
