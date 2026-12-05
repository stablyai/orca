import type { Editor } from '@tiptap/core'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { applyPromptTextChanges } from './native-chat-prompt-document'

/** The edits the formatting toolbar and the composer's keys make through the editor. */
export function nativeChatEditorTextCommands(
  editor: Editor
): Pick<NativeChatComposerInput, 'applyTextEdit' | 'undo' | 'redo'> {
  return {
    applyTextEdit: (edit) => applyPromptTextChanges(editor, edit),
    undo: () => {
      editor.commands.undo()
    },
    redo: () => {
      editor.commands.redo()
    }
  }
}
