import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { reconcileSerializedMarkdown } from '../document/rich-markdown-source-reconcile'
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

function taskTexts(source: string): string[] {
  const editor = createEditor(source)
  const texts: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'taskItem') {
      texts.push(node.firstChild?.textContent ?? '')
    }
  })
  editor.destroy()
  return texts
}

function toggleTask(source: string, index: number): string {
  const editor = createEditor(source)
  const baseCanonical = editor.getMarkdown()
  let seen = 0
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === 'taskItem' && seen++ === index) {
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(position, undefined, {
          ...node.attrs,
          checked: !node.attrs.checked
        })
      )
    }
  })
  const edited = editor.getMarkdown()
  editor.destroy()
  return reconcileSerializedMarkdown({
    originalSource: source,
    baseCanonical,
    edited,
    roundTrip
  })
}

describe('RichMarkdownTaskList tab indentation', () => {
  it('nests a subtask indented with one tab', () => {
    expect(taskTexts('- [ ] Ship\n\t- [ ] Write tests\n\t- [x] Update docs\n')).toEqual([
      'Ship',
      'Write tests',
      'Update docs'
    ])
    expect(roundTrip('- [ ] Ship\n\t- [ ] Write tests\n')).toBe('- [ ] Ship\n  - [ ] Write tests')
  })

  it('nests deeper tab levels and keeps the following blocks', () => {
    expect(
      roundTrip('- [ ] a\n\t- [ ] b\n\t\t- [ ] c\n- [ ] d\n\nAfter\n\n```\n\tcode\n```\n')
    ).toBe('- [ ] a\n  - [ ] b\n    - [ ] c\n- [ ] d\n\nAfter\n\n```\n\tcode\n```')
  })

  it('keeps the tab-indented source when a subtask is toggled', () => {
    expect(toggleTask('- [ ] Ship\n\t- [ ] Write tests\n\t- [ ] Update docs\n', 2)).toBe(
      '- [ ] Ship\n\t- [ ] Write tests\n\t- [x] Update docs\n'
    )
  })

  it('keeps the first letter of a tab-indented continuation line', () => {
    expect(roundTrip('- [ ] Buy milk\n\tfrom the corner shop\n')).toBe(
      '- [ ] Buy milk\n\n  from the corner shop'
    )
  })

  it('keeps tabs inside fenced code nested in a task', () => {
    const editor = createEditor('- [ ] a\n\t- [ ] b\n\n  ```\n  \tx\n  ```\n')
    const code: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'codeBlock') {
        code.push(node.textContent)
      }
    })
    editor.destroy()
    expect(code).toEqual(['\tx'])
  })

  it('does not close a fence on a line that carries an info string', () => {
    const editor = createEditor('- [ ] a\n\t- [ ] b\n\n  ```\n  ```text\n  \tx\n  ```\n')
    const code: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'codeBlock') {
        code.push(node.textContent)
      }
    })
    editor.destroy()
    expect(code).toEqual(['```text\n\tx'])
  })
})
