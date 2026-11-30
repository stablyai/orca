// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'

import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { syncSlashMenu } from './rich-markdown-slash-commands'

function slashQueryAfterTyping(text: string): string | null {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: `<p>${text}</p>`
  })
  try {
    editor.commands.setTextSelection(text.length + 1)
    let query: string | null = null
    syncSlashMenu(editor, root, (next) => {
      if (typeof next !== 'function') {
        query = next?.query ?? null
      }
    })
    return query
  } finally {
    editor.destroy()
    root.remove()
  }
}

describe('syncSlashMenu', () => {
  it('opens for a non-Latin query at the start of a block but not mid-sentence', () => {
    expect(slashQueryAfterTyping('/테이블')).toBe('테이블')
    expect(slashQueryAfterTyping('경로 /테이블')).toBeNull()
  })

  it('skips text longer than any block name', () => {
    expect(slashQueryAfterTyping(`/${'가'.repeat(64)}`)).toBe('가'.repeat(64))
    expect(slashQueryAfterTyping(`/${'가'.repeat(65)}`)).toBeNull()
  })
})
