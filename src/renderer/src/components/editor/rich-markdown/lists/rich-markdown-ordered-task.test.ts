import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from '../document/rich-markdown-source-reconcile'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { normalizeEmptyListItems } from '../schema/rich-markdown-normalize'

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

function listItems(source: string): string[] {
  const editor = createEditor(source)
  const items: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'taskItem') {
      items.push(`${node.attrs.checked ? '[x]' : '[ ]'} ${node.firstChild?.textContent ?? ''}`)
    } else if (node.type.name === 'listItem') {
      items.push(node.firstChild?.textContent ?? '')
    }
  })
  editor.destroy()
  return items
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

describe('ordered task list items', () => {
  it('reads GFM task markers in an ordered list as checkboxes', () => {
    expect(listItems('1. [x] Migrate\n2. Plain step\n3. [ ] Restart\n')).toEqual([
      '[x] Migrate',
      'Plain step',
      '[ ] Restart'
    ])
    expect(listItems('- a\n  1. [X] nested\n')).toEqual(['a', '[x] nested'])
  })

  it('leaves text that is not a task marker alone', () => {
    expect(listItems('1. [ ]a\n2. [y] b\n3. [ ]\n')).toEqual(['[ ]a', '[y] b', '[ ]'])
  })

  it('writes ordered task items with their numbers', () => {
    expect(roundTrip('3. [ ] a\n4. [x] b\n   - [ ] sub\n5. c\n')).toBe(
      '3. [ ] a\n4. [x] b\n   - [ ] sub\n5. c'
    )
    expect(roundTrip('1. [ ] a\n   continued\n')).toBe('1. [ ] a\n   continued')
  })

  it('saves a toggled ordered task without rewriting the rest of the list', () => {
    expect(toggleTask('1) [ ] a\n2) [ ] b\n', 1)).toBe('1) [ ] a\n2) [x] b\n')
    expect(toggleTask('Intro\n\n10. [x] a\n11. plain\n12. [ ] c\n', 1)).toBe(
      'Intro\n\n10. [x] a\n11. plain\n12. [x] c\n'
    )
  })
})
