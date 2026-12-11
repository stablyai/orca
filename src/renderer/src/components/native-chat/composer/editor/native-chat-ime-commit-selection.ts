import { Extension } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

// Why: Gureum commits on Enter with the syllable still selected, then passes that Enter on, which would replace it.
export const NativeChatImeCommitSelection = Extension.create({
  name: 'nativeChatImeCommitSelection',
  addProseMirrorPlugins() {
    // True only between an IME's Enter keydown and the commit that same key press makes.
    let enterCommits = false
    const reset = (): boolean => {
      enterCommits = false
      return false
    }
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            keydown: (_view, event) => {
              enterCommits = event.key === 'Enter' && isImeOwnedKeyboardEvent(event)
              return false
            },
            pointerdown: reset,
            blur: reset,
            compositionend: (view, event) => {
              if (!enterCommits) {
                return false
              }
              enterCommits = false
              // After ProseMirror ends the composition, before the passed-on Enter's own keydown task.
              queueMicrotask(() => {
                const { doc, selection } = view.state
                if (
                  !view.isDestroyed &&
                  !selection.empty &&
                  doc.textBetween(selection.from, selection.to) === event.data
                ) {
                  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, selection.to)))
                }
              })
              return false
            }
          }
        }
      })
    ]
  }
})
