import type { Editor } from '@tiptap/core'
import { isNativeChatComposerEditorDisposed } from './native-chat-composer-editor-owner'
import type { NativeChatComposerInput, TextRange } from './native-chat-composer-input'
import { applyPromptTextChanges } from './native-chat-prompt-document'
import { promptLeafString } from '@/store/native-chat/drafts/native-chat-prompt-document-text'

// One paragraph per line, so a newline sits between paragraphs in the text.
function pillRanges(editor: Editor): TextRange[] {
  const ranges: TextRange[] = []
  let offset = 0
  editor.state.doc.forEach((paragraph, _position, line) => {
    offset += line > 0 ? 1 : 0
    paragraph.forEach((node) => {
      const length = promptLeafString(node.type.name, node.attrs, node.text).length
      if (!node.isText) {
        ranges.push({ from: offset, to: offset + length })
      }
      offset += length
    })
  })
  return ranges
}

/** The edits the formatting toolbar and the composer's keys make through the editor. A disposed
 *  editor (the composer unmounted) takes none of them. */
export function nativeChatEditorTextCommands(
  editor: Editor
): Pick<NativeChatComposerInput, 'applyTextEdit' | 'pillRanges' | 'undo' | 'redo'> {
  const live = (): boolean => !isNativeChatComposerEditorDisposed(editor)
  return {
    applyTextEdit: (edit) => (live() ? applyPromptTextChanges(editor, edit) : false),
    pillRanges: () => (live() ? pillRanges(editor) : []),
    undo: () => {
      if (live()) {
        editor.commands.undo()
      }
    },
    redo: () => {
      if (live()) {
        editor.commands.redo()
      }
    }
  }
}
