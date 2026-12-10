// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'

import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { slashCommands } from './rich-markdown-slash-command-catalog'
import { filterRichMarkdownSlashCommands } from './rich-markdown-slash-command-filter'
import type {
  SlashCommand,
  SlashCommandId,
  SlashMenuState
} from './rich-markdown-slash-command-primitives'
import { syncSlashMenu } from './rich-markdown-slash-commands'

function slashMenuAfterTyping(text: string): SlashMenuState | null {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const editor = new Editor({
    element: root,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: `<p>${text}</p>`
  })
  try {
    editor.commands.setTextSelection(text.length + 1)
    let menu: SlashMenuState | null = null
    syncSlashMenu(editor, root, (next) => {
      if (typeof next !== 'function') {
        menu = next
      }
    })
    return menu
  } finally {
    editor.destroy()
    root.remove()
  }
}

function slashQueryAfterTyping(text: string): string | null {
  return slashMenuAfterTyping(text)?.query ?? null
}

function withLabel(id: SlashCommandId, label: string): SlashCommand {
  return { ...slashCommands.find((command) => command.id === id)!, label }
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

  it('keeps a decomposed query as typed and still finds the command', () => {
    const table = withLabel('table', '테이블')
    const quote = withLabel('blockquote', 'Citação')

    for (const [typed, expected] of [
      ['/테이블'.normalize('NFD'), table],
      ['/citação'.normalize('NFD'), quote]
    ] as const) {
      const menu = slashMenuAfterTyping(typed)
      // The query stays as typed; from/to are UTF-16 document positions around the slash text.
      expect(menu?.query).toBe(typed.slice(1))
      expect(menu?.from).toBe(1)
      expect(menu?.to).toBe(1 + typed.length)
      expect(filterRichMarkdownSlashCommands([table, quote], menu!.query)).toEqual([expected])
    }
  })
})
