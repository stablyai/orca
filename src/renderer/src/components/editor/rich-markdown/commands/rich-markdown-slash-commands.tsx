import type React from 'react'
import type { Editor } from '@tiptap/react'
import {
  isRichMarkdownBlockInsertDisabled,
  type SlashCommand,
  type SlashMenuState
} from './rich-markdown-slash-command-primitives'

// A slash query has no spaces and block names are short, so longer text cannot be one.
const MAX_SLASH_QUERY_LENGTH = 64

export function runSlashCommand(
  editor: Editor,
  slashMenu: { from: number; to: number },
  command: SlashCommand,
  onImageCommand?: () => void,
  onEmojiCommand?: () => void
): void {
  if (isRichMarkdownBlockInsertDisabled(editor, command.id)) {
    return
  }
  editor.chain().focus().deleteRange({ from: slashMenu.from, to: slashMenu.to }).run()
  // Route image commands to the editor’s picker because Electron does not support window.prompt.
  if (command.id === 'image' && onImageCommand) {
    onImageCommand()
    return
  }
  if (command.id === 'emoji' && onEmojiCommand) {
    onEmojiCommand()
    return
  }
  command.run(editor)
}

export function syncSlashMenu(
  editor: Editor,
  root: HTMLDivElement | null,
  setSlashMenu: React.Dispatch<React.SetStateAction<SlashMenuState | null>>
): void {
  // Stays open while an IME composes; the composing text is already in the doc.
  if (!root || !editor.isEditable) {
    setSlashMenu(null)
    return
  }

  const { state, view } = editor
  const { selection } = state
  if (!selection.empty) {
    setSlashMenu(null)
    return
  }

  const { $from } = selection
  if (!$from.parent.isTextblock || $from.parent.type.spec.code || editor.isActive('code')) {
    setSlashMenu(null)
    return
  }

  // Checked before reading the block text so long paragraphs stay O(1) per keystroke.
  if ($from.parentOffset > MAX_SLASH_QUERY_LENGTH + 1) {
    setSlashMenu(null)
    return
  }

  const blockTextBeforeCursor = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0')
  // Letters of any script, so a query can match the translated command names.
  const slashMatch = blockTextBeforeCursor.match(/^\s*\/([\p{L}\p{M}\p{N}-]*)$/u)
  if (!slashMatch) {
    setSlashMenu(null)
    return
  }

  const slashOffset = blockTextBeforeCursor.lastIndexOf('/')
  const start = selection.from - ($from.parentOffset - slashOffset)
  const coords = view.coordsAtPos(selection.from)
  const rect = root.getBoundingClientRect()

  setSlashMenu({
    query: slashMatch[1] ?? '',
    from: start,
    to: selection.from,
    left: coords.left - rect.left,
    top: coords.bottom - rect.top + 8
  })
}
