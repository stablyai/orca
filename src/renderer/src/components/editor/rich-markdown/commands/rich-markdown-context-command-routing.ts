import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import type { RichMarkdownContextMenuCommandPayload } from '#shared/editor/markdown/rich-markdown-context-menu'
import {
  runRichMarkdownTableAction,
  type RichMarkdownTableAction
} from '../tables/rich-markdown-table-actions'
import { toggleRichMarkdownChecklist } from '../tables/rich-markdown-cell-checkbox-toggle'
import { isRichMarkdownBlockInsertDisabled } from './rich-markdown-slash-command-primitives'

const CELL_BLOCKED_COMMANDS = [
  'code-block',
  'divider',
  'heading-1',
  'heading-2',
  'heading-3',
  'heading-4',
  'heading-5'
] as const

export function isRichMarkdownTableContextCommand(
  command: RichMarkdownContextMenuCommandPayload['command']
): command is RichMarkdownTableAction {
  return (
    command === 'insert-row-above' ||
    command === 'insert-row-below' ||
    command === 'delete-row' ||
    command === 'insert-column-left' ||
    command === 'insert-column-right' ||
    command === 'delete-column' ||
    command === 'delete-table'
  )
}

export function runRichMarkdownContextCommand({
  payload,
  editor,
  toggleLink,
  pickImage
}: {
  payload: RichMarkdownContextMenuCommandPayload
  editor: Editor
  toggleLink: () => void
  pickImage: () => void
}): void {
  const { command } = payload
  if (!command.startsWith('insert-') && !command.startsWith('delete-')) {
    try {
      const clickPosition = editor.view.posAtCoords({ left: payload.x, top: payload.y })?.pos
      const selection = editor.state.selection
      const clickInSelection =
        clickPosition !== undefined &&
        !selection.empty &&
        selection.ranges.some(
          (range) => clickPosition >= range.$from.pos && clickPosition <= range.$to.pos
        )
      if (clickPosition !== undefined && !clickInSelection) {
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(clickPosition)))
        )
      }
    } catch {
      return
    }
  }
  const block = CELL_BLOCKED_COMMANDS.find((id) => id === command)
  if (block && isRichMarkdownBlockInsertDisabled(editor, block)) {
    return
  }
  switch (command) {
    case 'add-link':
      toggleLink()
      return
    case 'bold':
      editor.chain().focus().toggleBold().run()
      return
    case 'italic':
      editor.chain().focus().toggleItalic().run()
      return
    case 'strike':
      editor.chain().focus().toggleStrike().run()
      return
    case 'inline-code':
      editor.chain().focus().toggleCode().run()
      return
    case 'code-block':
      editor.chain().focus().toggleCodeBlock().run()
      return
    case 'blockquote':
      editor.chain().focus().toggleBlockquote().run()
      return
    case 'paragraph':
      editor.chain().focus().setParagraph().run()
      return
    case 'heading-1':
      editor.chain().focus().setHeading({ level: 1 }).run()
      return
    case 'heading-2':
      editor.chain().focus().setHeading({ level: 2 }).run()
      return
    case 'heading-3':
      editor.chain().focus().setHeading({ level: 3 }).run()
      return
    case 'heading-4':
      editor.chain().focus().setHeading({ level: 4 }).run()
      return
    case 'heading-5':
      editor.chain().focus().setHeading({ level: 5 }).run()
      return
    case 'bullet-list':
      editor.chain().focus().toggleBulletList().run()
      return
    case 'ordered-list':
      editor.chain().focus().toggleOrderedList().run()
      return
    case 'task-list':
      toggleRichMarkdownChecklist(editor)
      return
    case 'image':
      pickImage()
      return
    case 'divider':
      editor.chain().focus().setHorizontalRule().run()
      return
    case 'insert-row-above':
    case 'insert-row-below':
    case 'delete-row':
    case 'insert-column-left':
    case 'insert-column-right':
    case 'delete-column':
    case 'delete-table':
      runRichMarkdownTableAction(editor, command, { clientX: payload.x, clientY: payload.y })
  }
}

export function isRichMarkdownContextCommandTarget(
  payload: RichMarkdownContextMenuCommandPayload,
  root: HTMLElement | null
): boolean {
  if (!root) {
    return false
  }
  const rect = root.getBoundingClientRect()
  return (
    payload.x >= rect.left &&
    payload.x <= rect.right &&
    payload.y >= rect.top &&
    payload.y <= rect.bottom
  )
}
