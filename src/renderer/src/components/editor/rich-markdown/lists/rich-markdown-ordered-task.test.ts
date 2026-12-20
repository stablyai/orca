import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from '../document/rich-markdown-source-reconcile'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { indentRichMarkdownListItem } from './rich-markdown-list-indent'

function createEditor(source: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  return editor
}

function roundTrip(markdown: string): string {
  const editor = createEditor(markdown)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

/** Node names in document order; a numbered checklist shows its start and delimiter. */
function outline(source: string): string {
  const editor = createEditor(source)
  const names: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'taskList' && node.attrs.ordered) {
      names.push(`taskList(${node.attrs.start}${node.attrs.delimiter})`)
    } else if (node.type.name === 'taskItem') {
      names.push(node.attrs.checked ? 'task[x]' : 'task[ ]')
    } else if (node.isText) {
      names.push(JSON.stringify(node.text))
    } else if (node.type.name !== 'paragraph') {
      names.push(node.type.name)
    }
  })
  editor.destroy()
  return names.join(' ')
}

/** Put the cursor in `text`, run `command`, and return the Markdown the editor then holds. */
function runAt(source: string, text: string, command: (editor: Editor) => boolean): string {
  const editor = createEditor(source)
  let position = -1
  editor.state.doc.descendants((node, offset) => {
    if (position === -1 && node.isText && node.text === text) {
      position = offset + text.length
    }
  })
  editor.commands.setTextSelection(position)
  command(editor)
  const markdown = editor.getMarkdown()
  editor.destroy()
  return markdown
}

function toggleTask(source: string, index: number): string {
  const editor = createEditor(source)
  const baseCanonical = editor.getMarkdown()
  let seen = 0
  let target = -1
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === 'taskItem' && seen++ === index) {
      target = position
    }
  })
  const node = editor.state.doc.nodeAt(target)
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(target, undefined, {
      ...node?.attrs,
      checked: !node?.attrs.checked
    })
  )
  const edited = editor.getMarkdown()
  editor.destroy()
  return reconcileSerializedMarkdown({ originalSource: source, baseCanonical, edited, roundTrip })
}

describe('numbered checklists', () => {
  it('reads an ordered list of GFM tasks as a task list that keeps its numbering', () => {
    expect(outline('1. [x] Migrate\n2. [ ] Restart\n')).toBe(
      'taskList(1.) task[x] "Migrate" task[ ] "Restart"'
    )
    expect(outline('3) [ ] a\n4) [X] b\n')).toBe('taskList(3)) task[ ] "a" task[x] "b"')
    expect(outline('- a\n  1. [ ] nested\n')).toBe(
      'bulletList listItem "a" taskList(1.) task[ ] "nested"'
    )
  })

  it('leaves a list that mixes tasks and plain items, or only looks like tasks, as it is', () => {
    expect(outline('1. [ ] a\n2. plain\n')).toBe('orderedList listItem "[ ] a" listItem "plain"')
    expect(outline('1. [ ]a\n2. [y] b\n')).toBe('orderedList listItem "[ ]a" listItem "[y] b"')
  })

  it('writes the numbers, delimiter and nested content back', () => {
    expect(roundTrip('3) [ ] a\n4) [x] b\n   - [ ] sub\n5) [ ] c\n')).toBe(
      '3) [ ] a\n4) [x] b\n   - [ ] sub\n5) [ ] c'
    )
    expect(roundTrip('1. [ ] a\n   continued\n2. [ ] \n')).toBe('1. [ ] a\n   continued\n2. [ ] ')
  })

  it('saves a ticked task without rewriting the rest of the list', () => {
    expect(toggleTask('Intro\n\n10. [x] a\n11. [ ] b\n\nEnd *x*\n', 1)).toBe(
      'Intro\n\n10. [x] a\n11. [x] b\n\nEnd *x*\n'
    )
  })

  it('numbers a new item and a nested one like an ordered list does', () => {
    const source = '1. [ ] a\n2. [x] b\n3. [ ] c\n'
    expect(runAt(source, 'b', (editor) => editor.commands.splitListItem('taskItem'))).toBe(
      '1. [ ] a\n2. [x] b\n3. [ ] \n4. [ ] c'
    )
    expect(runAt(source, 'b', indentRichMarkdownListItem)).toBe('1. [ ] a\n   1. [x] b\n2. [ ] c')
    expect(runAt('1. [ ] a\n   - [ ] n\n2. [x] b\n', 'b', indentRichMarkdownListItem)).toBe(
      '1. [ ] a\n   - [ ] n\n   - [x] b'
    )
  })

  it('keeps the numbering when the first item cannot be indented', () => {
    const source = '3. [ ] a\n4. [x] b\n'
    expect(runAt(source, 'a', indentRichMarkdownListItem)).toBe('3. [ ] a\n4. [x] b')
  })

  it('switches numbering from the list buttons and keeps the ticks', () => {
    const numbered = '1. [ ] a\n2. [x] b\n'
    const bulleted = '- [ ] a\n- [x] b'
    expect(runAt(numbered, 'b', (editor) => editor.commands.toggleOrderedList())).toBe(bulleted)
    expect(runAt(numbered, 'b', (editor) => editor.commands.toggleBulletList())).toBe(bulleted)
    expect(runAt(bulleted, 'b', (editor) => editor.commands.toggleOrderedList())).toBe(
      '1. [ ] a\n2. [x] b'
    )
  })

  it('keeps the stock list buttons outside a checklist', () => {
    expect(runAt('- a\n- b\n', 'b', (editor) => editor.commands.toggleOrderedList())).toBe(
      '1. a\n2. b'
    )
    expect(runAt('1. a\n2. b\n', 'b', (editor) => editor.commands.toggleBulletList())).toBe(
      '- a\n- b'
    )
    expect(runAt('1. a\n2. b\n', 'b', (editor) => editor.commands.toggleOrderedList())).toBe(
      '1. a\n\nb'
    )
  })
})
