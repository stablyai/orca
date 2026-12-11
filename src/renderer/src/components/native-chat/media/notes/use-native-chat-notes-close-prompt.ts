import { useEffect, useLayoutEffect, useRef } from 'react'
import type { NativeChatNotesConfirm } from './use-native-chat-notes-editor'

/** Runs `onTurnedDown` when the question a Close asked about words not yet added goes unanswered
 *  (Keep editing, Escape): the words are still unadded once the question goes. Answered (Save,
 *  Discard), no words are left unadded and the Close goes on, so it doesn't run. */
export function useNativeChatNotesClosePromptTurnedDown(
  editor: { confirm: NativeChatNotesConfirm | null; hasUnadded: boolean },
  onTurnedDown: () => void
): void {
  const asked = useRef(false)
  const closeAsked = editor.confirm?.reason === 'close'
  const { hasUnadded } = editor
  const latest = useRef(onTurnedDown)
  useLayoutEffect(() => {
    latest.current = onTurnedDown
  })
  useEffect(() => {
    if (closeAsked) {
      asked.current = true
      return
    }
    if (asked.current) {
      asked.current = false
      if (hasUnadded) {
        latest.current()
      }
    }
  }, [closeAsked, hasUnadded])
}
