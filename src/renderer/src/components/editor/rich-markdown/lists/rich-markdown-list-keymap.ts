import type { KeyboardShortcutCommand } from '@tiptap/core'
import { ListKeymap } from '@tiptap/extension-list'
import { joinTextblockForward } from '@tiptap/pm/commands'
import { joinPoint } from '@tiptap/pm/transform'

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
  addCommands() {
    return {
      // Transform.join, which Tiptap uses here, turns the soft breaks of wrapped lines into hard breaks.
      joinItemForward:
        () =>
        ({ state, dispatch }) => {
          try {
            return (
              joinPoint(state.doc, state.selection.$from.pos, 1) !== undefined &&
              joinTextblockForward(state, dispatch)
            )
          } catch {
            // An item that loaded with bare text in it cannot be joined.
            return false
          }
        }
    }
  },
  addKeyboardShortcuts() {
    const shortcuts = this.parent?.() ?? {}
    return {
      ...shortcuts,
      Delete: consumeJoinedText(shortcuts.Delete),
      'Mod-Delete': consumeJoinedText(shortcuts['Mod-Delete'])
    }
  }
})
