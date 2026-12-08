import type { Editor } from '@tiptap/react'
import { keyTokenFromInput } from '../../../../../../shared/keybindings/input-key-identities'
import { textInputOwnsComposition } from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import { getLinkBubblePosition } from './RichMarkdownLinkBubble'
import type { LinkBubbleState } from './RichMarkdownLinkBubble'
import {
  createEditableMarkdownLinkBubble,
  getRichMarkdownSelectionLinkBubble
} from './rich-markdown-selected-link-actions'

export function isLinkEditorShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'code' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey'>,
  platform: NodeJS.Platform
): boolean {
  const isMac = platform === 'darwin'
  const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  // Why: on macOS keyTokenFromInput maps Option-composed keys (Cmd+Option+K -> ˚) back to K.
  return (
    modifier &&
    !(isMac && event.altKey) &&
    !textInputOwnsComposition(event) &&
    keyTokenFromInput(event, platform) === 'K'
  )
}

export function handleRichMarkdownLinkShortcut({
  editor,
  event,
  isEditing,
  platform,
  root,
  setEditing,
  setLinkBubble
}: {
  editor: Editor | null
  event: KeyboardEvent
  isEditing: boolean
  platform: NodeJS.Platform
  root: HTMLElement | null
  setEditing: (editing: boolean) => void
  setLinkBubble: (bubble: LinkBubbleState | null) => void
}): boolean {
  if (!isLinkEditorShortcut(event, platform)) {
    return false
  }
  event.preventDefault()
  if (!editor) {
    return true
  }
  if (isEditing) {
    setEditing(false)
    setLinkBubble(null)
    editor.commands.focus()
    return true
  }
  // Citation atoms support action bubbles but cannot be edited through Markdown setLink/unsetLink.
  const selectionBubble = getRichMarkdownSelectionLinkBubble(editor, root)
  if (selectionBubble) {
    setLinkBubble(selectionBubble)
    setEditing(selectionBubble.kind === 'markdown')
    return true
  }
  const position = getLinkBubblePosition(editor, root)
  if (position) {
    setLinkBubble(createEditableMarkdownLinkBubble('', position))
    setEditing(true)
  }
  return true
}
