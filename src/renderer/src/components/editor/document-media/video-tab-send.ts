import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { holdNotesForSend, isNoteInFlight } from '@/store/slices/diff-comments/notes-send-in-flight'
import {
  clearDeliveredVideoNotes,
  readVideoTabNotes
} from '@/lib/editor/view-state/video-tab-notes'

export function prepareVideoTabSend(
  owner: EditorTabViewStateOwner,
  notes: ReturnType<typeof readVideoTabNotes>,
  close: () => void
) {
  let handedOff = false
  let unconfirmed = false
  const canSendPrompt = (): boolean =>
    !handedOff && readVideoTabNotes(owner) === notes && !isNoteInFlight(notes)
  const clear = (): void => {
    if (!unconfirmed) {
      clearDeliveredVideoNotes(notes)
    }
  }
  const onPromptHandedOff = (delivery: Promise<unknown>): void => {
    if (!handedOff) {
      handedOff = true
      holdNotesForSend([notes], delivery, clear)
      close()
    }
  }
  return {
    canSendPrompt,
    onPromptHandedOff,
    onUnconfirmed: () => {
      unconfirmed = true
    },
    onPromptDelivered: () => {
      // A newly launched agent may accept the prompt synchronously.
      if (!handedOff) {
        onPromptHandedOff(Promise.resolve({ delivered: true }))
      }
      clear()
    }
  }
}
