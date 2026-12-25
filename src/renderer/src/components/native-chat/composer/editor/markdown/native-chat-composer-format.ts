import { Extension, type Editor } from '@tiptap/core'
import {
  markdownFormatEdit,
  type MarkdownFormat
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-format-edits'
import {
  applyPromptTextChanges,
  promptText,
  promptTextOffset
} from '../native-chat-prompt-document'
import { mountedEditorView } from '../native-chat-mounted-editor-view'
import { composerMarkdownShortcuts } from './native-chat-composer-markdown'

/** Wraps or unwraps the selection's Markdown as typed text, so the draft is what the agent gets. */
export function applyComposerMarkdownFormat(editor: Editor, format: MarkdownFormat): boolean {
  const view = mountedEditorView(editor)
  if (!view?.editable || view.composing) {
    return false
  }
  const { doc, selection } = editor.state
  const edit = markdownFormatEdit(
    promptText(doc),
    promptTextOffset(doc, selection.from),
    promptTextOffset(doc, selection.to),
    format
  )
  return edit.changes.length > 0 && applyPromptTextChanges(editor, edit)
}

const mirroredEditors = new WeakSet<Editor>()

/** Main resolves Mod+B/K before the renderer, and leaves them to a Markdown editor it knows has
 *  focus; this tells it while the composer styles Markdown. */
export function mirrorComposerMarkdownFocus(editor: Editor, focused = editor.isFocused): void {
  const owns = focused && composerMarkdownShortcuts(editor)
  if (owns !== mirroredEditors.has(editor)) {
    if (owns) {
      mirroredEditors.add(editor)
    } else {
      mirroredEditors.delete(editor)
    }
    window.api.ui.setMarkdownEditorFocused(owns)
  }
}

const SHORTCUTS: Record<string, MarkdownFormat> = {
  'Mod-b': 'bold',
  'Mod-i': 'italic',
  'Mod-Shift-x': 'strike',
  'Mod-k': 'link'
}

/** Formatting chords for the composer while it styles Markdown. */
export const NativeChatComposerFormatKeys = Extension.create({
  name: 'nativeChatComposerFormatKeys',
  addKeyboardShortcuts() {
    const { editor } = this
    return Object.fromEntries(
      Object.entries(SHORTCUTS).map(([chord, format]) => [
        chord,
        () => {
          if (!composerMarkdownShortcuts(editor)) {
            return false
          }
          // Handled even when nothing changes, so the chord never reaches the app behind it.
          applyComposerMarkdownFormat(editor, format)
          return true
        }
      ])
    )
  },
  onFocus() {
    mirrorComposerMarkdownFocus(this.editor, true)
  },
  onBlur() {
    mirrorComposerMarkdownFocus(this.editor, false)
  },
  onDestroy() {
    if (mirroredEditors.delete(this.editor)) {
      window.api.ui.setMarkdownEditorFocused(false)
    }
  }
})
