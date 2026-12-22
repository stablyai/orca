// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { autoFocusRichEditor } from '../instance/rich-markdown-auto-focus'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

const DIAGRAM = '```mermaid\nflowchart LR\n  A --> B\n```'

let editor: Editor
let root: HTMLElement

function open(markdown: string): void {
  editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: markdown,
    contentType: 'markdown'
  })
}

function putCaretIn(text: string): void {
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text?.includes(text)) {
      editor.commands.setTextSelection(pos + node.text.indexOf(text) + 1)
    }
  })
}

function caret(): { block: string; sourcesShown: number } {
  return {
    block: editor.state.selection.$head.parent.textContent,
    sourcesShown: root.querySelectorAll('.is-source-shown').length
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(() => {
  editor.destroy()
  root.remove()
  vi.useRealTimers()
})

it('never leaves the caret in Mermaid source that stays folded', () => {
  open(`${DIAGRAM}\n\nBelow`)
  autoFocusRichEditor(editor, root)
  vi.advanceTimersByTime(50)
  expect(caret()).toEqual({ block: 'Below', sourcesShown: 0 })

  putCaretIn('A --> B')
  expect(caret()).toEqual({ block: 'flowchart LR\n  A --> B', sourcesShown: 1 })

  editor.commands.insertContent('1')
  expect(caret()).toEqual({ block: 'flowchart LR\n  A1 --> B', sourcesShown: 1 })

  putCaretIn('Below')
  expect(caret()).toEqual({ block: 'Below', sourcesShown: 0 })

  editor.commands.undo()
  expect(caret()).toEqual({ block: 'flowchart LR\n  A --> B', sourcesShown: 1 })

  editor.commands.setContent(`Above\n\n${DIAGRAM}`, {
    contentType: 'markdown',
    emitUpdate: false
  })
  expect(caret()).toEqual({ block: 'Above', sourcesShown: 0 })
})

it('shows the source when the block with the caret becomes a Mermaid block', () => {
  open('```text\nflowchart LR\n```')
  putCaretIn('flowchart')
  expect(caret()).toEqual({ block: 'flowchart LR', sourcesShown: 0 })

  editor.commands.updateAttributes('codeBlock', { language: 'mermaid' })
  expect(caret()).toEqual({ block: 'flowchart LR', sourcesShown: 1 })
})
