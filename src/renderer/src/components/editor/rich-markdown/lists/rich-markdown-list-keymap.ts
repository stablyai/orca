import type { KeyboardShortcutCommand } from '@tiptap/core'
import { ListKeymap } from '@tiptap/extension-list'

function consumeJoinedText(shortcut: KeyboardShortcutCommand): KeyboardShortcutCommand {
  return ({ editor }) => {
    const { doc } = editor.state
    if (shortcut({ editor })) {
      return true
    }

    // A list join can move text to the cursor but return false. Native Delete would erase the next character too.
    const { $from, empty } = editor.state.selection
    return (
      editor.state.doc !== doc &&
      empty &&
      $from.parent.isTextblock &&
      $from.parentOffset < $from.parent.content.size
    )
  }
}

export const RichMarkdownListKeymap = ListKeymap.extend({
  addKeyboardShortcuts() {
    const shortcuts = this.parent?.() ?? {}
    return {
      ...shortcuts,
      Delete: consumeJoinedText(shortcuts.Delete),
      'Mod-Delete': consumeJoinedText(shortcuts['Mod-Delete'])
    }
  }
})
