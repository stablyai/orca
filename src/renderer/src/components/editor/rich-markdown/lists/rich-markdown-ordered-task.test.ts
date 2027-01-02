import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { deleteAdjacentEmptyParagraph } from '../schema/rich-markdown-empty-paragraph-delete'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'
import { collapseEmptyListContinuationParagraph } from './rich-markdown-list-continuation'
import {
  indentRichMarkdownListItem,
  outdentRichMarkdownListItem
} from './rich-markdown-list-indent'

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
    if (node.type.name === 'taskList' && node.attrs.type === 'ordered') {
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

function endOf(editor: Editor, text: string): number {
  let position = -1
  editor.state.doc.descendants((node, offset) => {
    if (position === -1 && node.isText && node.text === text) {
      position = offset + text.length
    }
  })
  return position
}

/** Select from `text` to `endText`, run `command`, and return the Markdown the editor then holds. */
function runAt(
  source: string,
  text: string,
  command: (editor: Editor) => boolean,
  endText = text
): string {
  const editor = createEditor(source)
  editor.commands.setTextSelection({ from: endOf(editor, text), to: endOf(editor, endText) })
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
  it('reads an ordered list as a task list only when every item is a GFM task', () => {
    expect(outline('1. [x] Migrate\n2. [ ] Restart\n')).toBe(
      'taskList(1.) task[x] "Migrate" task[ ] "Restart"'
    )
    expect(outline('3) [ ] a\n4) [X] b\n')).toBe('taskList(3)) task[ ] "a" task[x] "b"')
    expect(outline('1. [x]\n   Migrate\n2. [ ]\n   Restart\n')).toBe(
      'taskList(1.) task[x] "Migrate" task[ ] "Restart"'
    )
    expect(outline('- a\n  1. [ ] nested\n')).toBe(
      'bulletList listItem "a" taskList(1.) task[ ] "nested"'
    )
    // Anything else stays an ordered list with its markers as text.
    expect(outline('1. [ ] a\n2. plain\n')).toBe('orderedList listItem "[ ] a" listItem "plain"')
    expect(outline('1. [ ]a\n2. [y] b\n')).toBe('orderedList listItem "[ ]a" listItem "[y] b"')
  })

  it('writes the numbers, delimiter and nested content back', () => {
    expect(roundTrip('3) [ ] a\n4) [x] b\n   - [ ] sub\n5) [ ] c\n')).toBe(
      '3) [ ] a\n4) [x] b\n   - [ ] sub\n5) [ ] c'
    )
    expect(roundTrip('- a\n  1. [ ] b\n\n     more\n')).toBe('- a\n  1. [ ] b\n  \n     more')
    expect(roundTrip('1. [ ] a\n   continued\n2. [ ] \n')).toBe('1. [ ] a\n   continued\n2. [ ] ')
  })

  it('saves a ticked task without rewriting the rest of the list', () => {
    expect(toggleTask('Intro\n\n10. [x] a\n11. [ ] b\n\nEnd *x*\n', 1)).toBe(
      'Intro\n\n10. [x] a\n11. [x] b\n\nEnd *x*\n'
    )
  })

  it('renumbers only the list the selected items were sunk into', () => {
    const nested = '1. [ ] a\n   \n   3. [ ] x\n   4. [ ] y\n2. [ ] b'
    // The selection reaches the outer first item, so nothing can be indented.
    expect(runAt(nested, 'y', indentRichMarkdownListItem, 'b')).toBe(nested)
    expect(
      runAt(
        '1. [ ] a\n2. [ ] b\n   3. [ ] x\n   4. [ ] y\n3. [ ] c\n',
        'y',
        indentRichMarkdownListItem,
        'c'
      )
    ).toBe('1. [ ] a\n   1. [ ] b\n      \n      3. [ ] x\n      4. [ ] y\n   2. [ ] c')
  })

  it('keeps the marker as text when a numbered task moves out from under a plain item', () => {
    expect(runAt('1. a\n   1. [x] b\n', 'b', outdentRichMarkdownListItem)).toBe('1. a\n2. [x] b')
    expect(
      runAt('- a\n  1. [x] b\n  2. [ ] c\n  3. [x] d\n', 'b', outdentRichMarkdownListItem, 'c')
    ).toBe('- a\n- \\[x\\] b\n- \\[ \\] c\n  \n  3. [x] d')
    // A selection that ends in the outer list lifts that list and leaves the nested tasks alone.
    expect(
      runAt('1. aa\n   1. [x] bb\n   2. [x] cc\n2. dd\n', 'bb', outdentRichMarkdownListItem, 'dd')
    ).toBe('aa\n\n1. [x] bb\n2. [x] cc\n\ndd')
  })

  it('writes no marker into a new item moved out from under a plain item', () => {
    const addItem = (editor: Editor): boolean => {
      editor.commands.splitListItem('taskItem')
      const moved = outdentRichMarkdownListItem(editor)
      editor.view.dispatch(editor.state.tr.insertText('n'))
      return moved
    }
    expect(runAt('- a\n  1. [x] b\n  2. [ ] c\n- d\n', 'b', addItem)).toBe(
      '- a\n  1. [x] b\n- n\n  \n  3. [ ] c\n- d'
    )
    expect(runAt('1. a\n   1. [x] b\n   2. [ ] c\n2. d\n', 'c', addItem)).toBe(
      '1. a\n   1. [x] b\n   2. [ ] c\n2. n\n3. d'
    )
  })

  it('does not delete a new empty subtask as if it were a line of the outer item', () => {
    const editor = createEditor('1. a\n   1. [x] b\n   2. [ ] c\n2. d\n')
    editor.commands.setTextSelection(endOf(editor, 'c'))
    editor.commands.splitListItem('taskItem')
    const before = editor.getJSON()
    expect(collapseEmptyListContinuationParagraph(editor)).toBe(false)
    expect(editor.getJSON()).toEqual(before)
    editor.destroy()
  })

  it('switches numbering from the list buttons and keeps the ticks', () => {
    const numbered = '1. [ ] a\n2. [x] b\n'
    const bulleted = '- [ ] a\n- [x] b'
    expect(runAt(numbered, 'b', (editor) => editor.commands.toggleOrderedList())).toBe(bulleted)
    expect(runAt(numbered, 'b', (editor) => editor.commands.toggleBulletList())).toBe(bulleted)
    expect(runAt(bulleted, 'b', (editor) => editor.commands.toggleOrderedList())).toBe(
      '1. [ ] a\n2. [x] b'
    )
    // Next to a numbered checklist it joins that list instead of starting again at 1.
    expect(
      runAt('1. [ ] aa\n2. [ ] bb\n- [x] cc\n', 'cc', (editor) =>
        editor.commands.toggleOrderedList()
      )
    ).toBe('1. [ ] aa\n2. [ ] bb\n3. [x] cc')
    // A selection past the checklist becomes one plain list, with the ticks as text.
    expect(
      runAt(
        '1. [x] aa\n2. [ ] bb\n\npara\n',
        'aa',
        (editor) => editor.commands.toggleOrderedList(),
        'para'
      )
    ).toBe('1. [x] aa\n2. [ ] bb\n3. para')
    // The stock toggle also converts nested checklists that the selection does not reach.
    expect(
      runAt('- [x] aa\n  1. [x] bb\n  2. [ ] cc\n- [ ] dd\n', 'aa', (editor) =>
        editor.commands.toggleBulletList()
      )
    ).toBe('- aa\n  - \\[x\\] bb\n  - \\[ \\] cc\n- dd')
    const toggleAll = (editor: Editor): boolean =>
      editor.chain().selectAll().toggleBulletList().run()
    expect(runAt('1. [x] aa\n2. [ ] bb\n', 'aa', toggleAll)).toBe('- [x] aa\n- [ ] bb')
    expect(runAt('1. [x] aa\n   - [x] bb\n   - [ ] cc\n2. [ ] dd\n', 'aa', toggleAll)).toBe(
      '- [x] aa\n  - [x] bb\n  - [ ] cc\n- [ ] dd'
    )
  })

  it('leaves a numbered checklist alone when text or bullets next to it become a checklist', () => {
    const toggle = (editor: Editor): boolean => editor.commands.toggleTaskList()
    const numbered = '5) [ ] b\n6) [x] c'
    expect(runAt(`a\n\n${numbered}\n`, 'a', toggle)).toBe(`- [ ] a\n\n${numbered}`)
    expect(runAt(`- a\n\n${numbered}\n`, 'a', toggle)).toBe(`- [ ] a\n\n${numbered}`)
    expect(runAt(`${numbered}\n\na\n`, 'a', toggle)).toBe(`${numbered}\n\n- [ ] a`)
    expect(runAt('- a\n  1. [ ] b\n- c\n', 'a', toggle)).toBe('- [ ] a\n  1. [ ] b\n- [ ] c')
  })

  it('keeps nested ticks when the parent list becomes a checklist', () => {
    const toggle = (editor: Editor): boolean => editor.commands.toggleTaskList()
    const saved = '- [ ] pp\n  1. [x] bb\n  2. [ ] cc\n- [ ] qq'
    expect(runAt('- pp\n  1. [x] bb\n  2. [ ] cc\n- qq\n', 'pp', toggle)).toBe(saved)
    expect(runAt('1. pp\n   1. [x] bb\n   2. [ ] cc\n2. qq\n', 'qq', toggle)).toBe(saved)
  })

  it('continues the numbers of a checklist in the numbered list after it', () => {
    const checklist = '1. [x] aa\n2. [ ] bb'
    const toggle = (editor: Editor): boolean => editor.commands.toggleOrderedList()
    expect(runAt(`${checklist}\n\nend\n`, 'end', toggle)).toBe(`${checklist}\n\n3. end`)
    expect(runAt(`aa\n\n1. [x] bb\n2. [ ] cc\n`, 'aa', toggle)).toBe(
      '1. aa\n\n2. [x] bb\n3. [ ] cc'
    )
    expect(
      runAt('1. pp\n   1. [x] bb\n   2. [ ] cc\n2. qq\n', 'qq', indentRichMarkdownListItem)
    ).toBe('1. pp\n   1. [x] bb\n   2. [ ] cc\n   3. qq')
    expect(
      runAt(
        '1. [x] a\n2. [x] build\n   1. [x] sub\n3. deploy\n4. [ ] z\n',
        'deploy',
        indentRichMarkdownListItem
      )
    ).toBe('1. [x] a\n2. [x] build\n   1. [x] sub\n   2. deploy\n3. [ ] z')
    const deleteGap = (editor: Editor): boolean => {
      editor.view.dispatch(
        editor.state.tr.delete(endOf(editor, 'gap') - 'gap'.length, endOf(editor, 'gap'))
      )
      return deleteAdjacentEmptyParagraph(editor, 'backward')
    }
    expect(runAt(`${checklist}\n\ngap\n\n1. zz\n2. yy\n`, 'gap', deleteGap)).toBe(
      `${checklist}\n\n3. zz\n4. yy`
    )
    expect(runAt('1. [ ] aa\n   1. bb\n2. [x] dd\n', 'dd', indentRichMarkdownListItem)).toBe(
      '1. [ ] aa\n   1. bb\n   2. [x] dd'
    )
    const deleteGapAndType = (editor: Editor): boolean => {
      const deleted = deleteGap(editor)
      editor.view.dispatch(editor.state.tr.insertText('Q'))
      return deleted
    }
    // The cursor stays in the list before the gap, so another Backspace cannot remove a tick.
    expect(runAt('1. aa\n2. cc\n\ngap\n\n1. [x] bb\n2. [ ] dd\n', 'gap', deleteGapAndType)).toBe(
      '1. aa\n2. ccQ\n\n3. [x] bb\n4. [ ] dd'
    )
    // A rule that ends the list is not selected, so typing cannot replace it.
    expect(runAt('- aa\n\n  ---\n\ngap\n\nend\n', 'gap', deleteGapAndType)).toBe(
      '- aa\n  \n  ---\n\nQend'
    )
  })

  it('saves markers that are still text without escapes', () => {
    const typeMarker = (editor: Editor): boolean => {
      const { from } = editor.state.selection
      editor.view.dispatch(editor.state.tr.insertText('[ ] ', from - 2))
      return true
    }
    expect(runAt('1. zz\n', 'zz', typeMarker)).toBe('1. [ ] zz')
    expect(runAt('- a\n  1. zz\n', 'zz', typeMarker)).toBe('- a\n  1. [ ] zz')
    expect(runAt('> 1. b\n>    1. zz\n', 'zz', typeMarker)).toBe('> 1. b\n>    1. [ ] zz')

    const deleteItem = (editor: Editor): boolean => editor.commands.deleteNode('listItem')
    expect(runAt('1. [ ] a\n2. [X] b\n3. plain\n', 'plain', deleteItem)).toBe('1. [ ] a\n2. [X] b')
  })
})
