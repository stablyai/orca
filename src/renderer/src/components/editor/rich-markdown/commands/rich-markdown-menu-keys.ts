import type { Dispatch, SetStateAction } from 'react'
import type { KeyHandlerContext } from './rich-markdown-key-handler-context'
import { commitRow } from '../doc-links/rich-markdown-commands'
import { runSlashCommand } from './rich-markdown-slash-commands'

/** Arrow up/down through a menu that has rows, wrapping at both ends. */
function stepMenuSelection(
  event: KeyboardEvent,
  rowCount: number,
  setIndex: Dispatch<SetStateAction<number>>
): boolean {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return false
  }
  const step = event.key === 'ArrowDown' ? 1 : rowCount - 1
  event.preventDefault()
  setIndex((currentIndex) => (currentIndex + step) % rowCount)
  return true
}

const DOC_LINK_MENU_KEYS = ['ArrowDown', 'ArrowUp', 'Enter', 'Tab']

/** Undefined: no doc-link menu is open, or the key isn't one of its keys. */
export function handleDocLinkMenuKey(
  ctx: KeyHandlerContext,
  event: KeyboardEvent
): boolean | undefined {
  const menu = ctx.docLinkMenuRef.current
  if (!menu) {
    return undefined
  }
  const rows = ctx.filteredDocLinkRowsRef.current
  const editor = ctx.editorRef.current
  if (event.key === 'Escape') {
    event.preventDefault()
    ctx.setDocLinkMenu(null)
    return true
  }
  if (!DOC_LINK_MENU_KEYS.includes(event.key)) {
    // Selection/content updates resync the trigger and popover.
    return undefined
  }
  // With no rows, let Enter create a paragraph; the next sync closes the menu.
  if (rows.length === 0) {
    return false
  }
  if (stepMenuSelection(event, rows.length, ctx.setSelectedDocLinkIndex)) {
    return true
  }
  if (!editor) {
    return false
  }
  event.preventDefault()
  const selectedRow = rows[ctx.selectedDocLinkIndexRef.current] ?? rows[0]
  if (selectedRow) {
    commitRow(editor, menu, selectedRow)
  }
  return true
}

export function handleSlashMenuKey(ctx: KeyHandlerContext, event: KeyboardEvent): boolean {
  const menu = ctx.slashMenuRef.current
  if (!menu) {
    return false
  }
  const commands = ctx.filteredSlashCommandsRef.current
  if (event.key === 'Escape') {
    event.preventDefault()
    ctx.setSlashMenu(null)
    return true
  }
  if (commands.length === 0) {
    return false
  }
  // The lifetime-stable handler must read the current editor and the highlighted command from their refs.
  const editor = ctx.editorRef.current
  if (!editor) {
    return false
  }
  if (stepMenuSelection(event, commands.length, ctx.setSelectedCommandIndex)) {
    return true
  }
  if (event.key !== 'Enter' && event.key !== 'Tab') {
    return false
  }
  event.preventDefault()
  const selectedCommand = commands[ctx.selectedCommandIndexRef.current]
  if (selectedCommand) {
    runSlashCommand(
      editor,
      menu,
      selectedCommand,
      () => ctx.handleLocalImagePickRef.current(),
      () => ctx.handleEmojiPickRef.current(menu)
    )
  }
  return true
}
