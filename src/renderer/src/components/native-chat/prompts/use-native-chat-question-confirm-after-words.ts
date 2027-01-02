import type { RefObject } from 'react'
import {
  dictationAnswerIn,
  type DictationAnswer
} from '@/store/slices/dictation/dictation-composer-registry'
import { useSendAfterDictation } from '../../dictation/use-dictation-queued-send'

/** Confirms the open question once the words being spoken for it have landed; dropped if it is left first. */
export function useNativeChatQuestionConfirmAfterWords(
  cardRef: RefObject<HTMLElement | null>,
  confirm: (fromKeyboard: boolean) => void,
  /** Whether confirming would send the whole answer, once this question has one; read only if the press waits. */
  submits: () => boolean
): (fromKeyboard?: boolean) => void {
  const send = useSendAfterDictation<{ answer?: DictationAnswer; fromKeyboard: boolean }>(
    cardRef,
    (press) => {
      if (press && press.answer === dictationAnswerIn(cardRef.current)) {
        confirm(press.fromKeyboard)
      }
    }
  )
  return (fromKeyboard = true) => {
    const answer = dictationAnswerIn(cardRef.current)
    if (answer) {
      answer.submits = submits
    }
    send({ answer, fromKeyboard })
  }
}
