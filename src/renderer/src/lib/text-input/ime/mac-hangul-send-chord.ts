import { useState } from 'react'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { isImeOwnedKeyboardEvent } from './ime-composition-keyboard-event'

// Hangul has no candidate step, so its commit is final; other scripts may still be converting.
const HANGUL_ONLY = /^\p{Script=Hangul}+$/u
const COMMIT_WINDOW_MS = 100

type MacHangulSendChord = {
  /** Call for every keydown; true when macOS delivers an already replayed press again. */
  ownsKeyDown: (event: KeyboardEvent) => boolean
  replayAfterCommit: (event: CompositionEvent, settleDraft: () => void) => void
}

/** macOS commits Hangul on Cmd+Enter but usually never passes the key on, so replay it once. */
export function createMacHangulSendChord(): MacHangulSendChord {
  let composingPress: KeyboardEvent | null = null
  let replayedAt = -1
  let replay: KeyboardEvent | null = null
  return {
    ownsKeyDown: (event) => {
      const composing = isImeOwnedKeyboardEvent(event)
      const isChord = event.key === 'Enter' && event.metaKey
      composingPress = isMacPlatform() && composing && isChord && !event.repeat ? event : null
      // A press delivered again keeps its original time, which only our replay may share.
      return !composing && isChord && event !== replay && event.timeStamp <= replayedAt
    },
    replayAfterCommit: (event, settleDraft) => {
      const press = composingPress
      const { target } = event
      composingPress = null
      if (
        !press ||
        !target ||
        !HANGUL_ONLY.test(event.data) ||
        event.timeStamp - press.timeStamp > COMMIT_WINDOW_MS
      ) {
        return
      }
      replayedAt = press.timeStamp
      const { altKey, code, ctrlKey, metaKey, shiftKey } = press
      // ProseMirror reads the committed text in a microtask queued before this one.
      queueMicrotask(() => {
        settleDraft()
        replay = new KeyboardEvent('keydown', {
          key: 'Enter',
          code,
          altKey,
          ctrlKey,
          metaKey,
          shiftKey,
          bubbles: true,
          cancelable: true
        })
        target.dispatchEvent(replay)
      })
    }
  }
}

export function useMacHangulSendChord(): MacHangulSendChord {
  return useState(createMacHangulSendChord)[0]
}
