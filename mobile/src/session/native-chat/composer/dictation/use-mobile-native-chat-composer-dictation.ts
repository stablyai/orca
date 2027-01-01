import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { MobileDictationDraftWriter } from '../../../../dictation/mobile-dictation-away-insert'
import {
  insertDictationText,
  splitDraftForDictation,
  type MobileDictationAnchor
} from '../../../../dictation/mobile-dictation-text-insertion'
import {
  mobileNativeChatDraftDestination,
  registerMobileNativeChatTextDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatDictationPreviewContext } from './mobile-native-chat-dictation-preview-context'
import {
  mobileNativeChatDraftTakesWords,
  readMobileNativeChatBoxQuestion
} from '../drafts/mobile-native-chat-draft-table'
import { setMobileNativeChatDraftText } from '../drafts/mobile-native-chat-draft-store'

// Only the shared draft store needs a destination. A field with its own writer keeps none: nothing
// would ever close it, and each tab update scans every one held.
type DraftWriter = (insert: (draft: string) => string, question: string | null) => boolean | void

function draftWriter(scope: string): DraftWriter {
  const destination = mobileNativeChatDraftDestination(scope)
  return (insert, question) => {
    // A retired tab's late dictation must not revive its draft.
    if (!destination.active || !mobileNativeChatDraftTakesWords(scope, question)) {
      return false
    }
    setMobileNativeChatDraftText(destination, insert, 'edit', question)
  }
}

// The composer's side of dictation: where its words land, and the grey words heard so far.
export function useMobileNativeChatComposerDictation({
  draftScopeKey,
  value,
  insertDictation,
  captureAway,
  placeCaret
}: {
  draftScopeKey: string | null | undefined
  value: string
  insertDictation: ((insert: (draft: string) => string) => boolean | void) | undefined
  captureAway?: (anchor: MobileDictationAnchor | null) => MobileDictationDraftWriter
  placeCaret: (at: number) => void
}) {
  // Dictation lands on the selection the field had when it started, so taps elsewhere while talking don't move it.
  const selectionRef = useRef<MobileDictationAnchor | null>(null)
  const shownScopeRef = useRef(draftScopeKey)
  const hasAwayWriter = captureAway !== undefined
  useLayoutEffect(() => {
    shownScopeRef.current = draftScopeKey
    // Another chat's draft: its selection is unknown until the field reports one.
    selectionRef.current = null
    // A hidden chat keeps its caret. Only a closed item editor needs the away writer.
    return () => {
      if (hasAwayWriter) {
        shownScopeRef.current = null
      }
    }
  }, [draftScopeKey, hasAwayWriter])
  const captureWriter = useEffectEvent((anchor: MobileDictationAnchor | null) =>
    captureAway?.(anchor)
  )
  useEffect(() => {
    if (!draftScopeKey) {
      return
    }
    const write: DraftWriter = insertDictation ?? draftWriter(draftScopeKey)
    return registerMobileNativeChatTextDestination(draftScopeKey, () => {
      const anchor = selectionRef.current
      const writer = captureWriter(anchor)
      const question = readMobileNativeChatBoxQuestion(draftScopeKey)
      return {
        scope: draftScopeKey,
        question,
        anchor,
        writer,
        insert: (text) => {
          // A reopened item can share the same session while its original editor is gone.
          if (writer && shownScopeRef.current !== draftScopeKey) {
            return writer.insert(text)
          }
          // Text typed in a connection gap keeps this editor open for a repeat of the question.
          if (writer?.owns?.() === false) {
            return false
          }
          const landed = { caret: 0, text: '' }
          const inserted = write((draft) => {
            const next = insertDictationText(draft, text, anchor)
            landed.caret = next.caret
            landed.text = next.text
            return next.text
          }, question)
          // A reused composer may show another chat by now; only its own draft's caret moves.
          if (
            inserted !== false &&
            shownScopeRef.current === draftScopeKey &&
            readMobileNativeChatBoxQuestion(draftScopeKey) === question
          ) {
            selectionRef.current = { start: landed.caret, end: landed.caret, text: landed.text }
            placeCaret(landed.caret)
          }
          return inserted
        }
      }
    })
  }, [draftScopeKey, insertDictation, placeCaret])
  const heard = useContext(MobileNativeChatDictationPreviewContext)
  const preview =
    heard &&
    heard.scope === (draftScopeKey ?? null) &&
    (heard.question ?? null) ===
      (draftScopeKey ? readMobileNativeChatBoxQuestion(draftScopeKey) : null)
      ? { ...splitDraftForDictation(value, heard.text, heard.anchor), text: heard.text }
      : null
  return {
    preview,
    /** The field's selection, as a place in the draft. */
    readSelection: (anchor: MobileDictationAnchor) => {
      selectionRef.current = anchor
    }
  }
}
