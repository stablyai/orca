import type { Editor } from '@tiptap/core'
import type { NativeChatComposerInput, TextRange } from './native-chat-composer-input'
import { applyPromptTextChanges } from './native-chat-prompt-document'
import { promptLeafString } from './native-chat-prompt-document-text'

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

/** The edits the formatting toolbar and the composer's keys make through the editor. */
export function nativeChatEditorTextCommands(
  editor: Editor
): Pick<NativeChatComposerInput, 'applyTextEdit' | 'pillRanges' | 'undo' | 'redo'> {
  return {
    applyTextEdit: (edit) => applyPromptTextChanges(editor, edit),
    pillRanges: () => pillRanges(editor),
    undo: () => {
      editor.commands.undo()
    },
    redo: () => {
      editor.commands.redo()
    }
  }
}
