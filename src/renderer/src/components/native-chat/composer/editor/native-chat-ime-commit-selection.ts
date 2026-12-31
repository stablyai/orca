import { Extension } from '@tiptap/core'
import { Plugin, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

// Why: Gureum commits on Enter with the syllable still selected, then passes that Enter on; every Enter path would replace it.
export const NativeChatImeCommitSelection = Extension.create({
  name: 'nativeChatImeCommitSelection',
  addProseMirrorPlugins() {
    // True only between an IME's Enter keydown and the commit that same key press makes.
    let enterCommits = false
    // The text that Enter committed, until the next key: the selection it left may reach the state late.
    let committedText: string | null = null
    const reset = (): boolean => {
      enterCommits = false
      committedText = null
      return false
    }
    const collapse = (state: EditorState): Transaction | null => {
      const { doc, selection } = state
      if (
        !committedText ||
        selection.empty ||
        doc.textBetween(selection.from, selection.to) !== committedText
      ) {
        return null
      }
      // Once: a later selection of the same text is the user's.
      committedText = null
      return state.tr.setSelection(TextSelection.create(doc, selection.to))
    }
    return [
      new Plugin({
        // A selection read from the DOM after the commit is collapsed as it enters the state.
        appendTransaction: (_transactions, _oldState, state) => collapse(state),
        props: {
          handleDOMEvents: {
            keydown: (_view, event) => {
              committedText = null
              enterCommits = event.key === 'Enter' && isImeOwnedKeyboardEvent(event)
              return false
            },
            pointerdown: reset,
            blur: reset,
            compositionend: (view, event) => {
              committedText = enterCommits ? event.data : null
              enterCommits = false
              if (committedText) {
                // After ProseMirror ends the composition and before the passed-on Enter's keydown task,
                // so the composer's own key handlers see a caret too.
                queueMicrotask(() => {
                  const collapsed = view.isDestroyed ? null : collapse(view.state)
                  if (collapsed) {
                    view.dispatch(collapsed)
                  }
                })
              }
              return false
            }
          }
        }
      })
    ]
  }
})
