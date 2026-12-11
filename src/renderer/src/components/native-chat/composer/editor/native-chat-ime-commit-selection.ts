import { Extension } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

// Why: Gureum commits on Enter with the syllable still selected, then passes that Enter on, which would replace it.
export const NativeChatImeCommitSelection = Extension.create({
  name: 'nativeChatImeCommitSelection',
  addProseMirrorPlugins() {
    // True only between an IME's Enter keydown and the commit that same key press makes.
    let enterCommits = false
    // The text that Enter committed, until the next key press: the Enter the IME passes on.
    let enterCommittedText: string | null = null
    const reset = (): boolean => {
      enterCommits = false
      enterCommittedText = null
      return false
    }
    return [
      new Plugin({
        props: {
          // Runs after ProseMirror reads the DOM for this key, so this is the selection the Enter would replace.
          handleKeyDown: (view, event) => {
            const committedText = enterCommittedText
            enterCommittedText = null
            const { doc, selection } = view.state
            if (
              event.key === 'Enter' &&
              committedText &&
              !selection.empty &&
              doc.textBetween(selection.from, selection.to) === committedText
            ) {
              view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, selection.to)))
            }
            return false
          },
          handleDOMEvents: {
            keydown: (_view, event) => {
              if (event.key !== 'Enter') {
                enterCommittedText = null
              }
              enterCommits = event.key === 'Enter' && isImeOwnedKeyboardEvent(event)
              return false
            },
            pointerdown: reset,
            blur: reset,
            compositionend: (_view, event) => {
              enterCommittedText = enterCommits ? event.data : null
              enterCommits = false
              return false
            }
          }
        }
      })
    ]
  }
})
