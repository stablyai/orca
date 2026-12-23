import { appendDictationText } from '../../../../../shared/speech/dictation/dictation-transcript-spacing'
import {
  insertIntoDictationComposer,
  type DictationComposerTarget
} from '../../dictation/dictation-composer-registry'
import { startCollectedDictation } from '../../dictation/dictation-collect-request'
import { sendAfterCollectedDictation } from '../../dictation/use-dictation-queued-send'

export type VoiceCallTurn = {
  /** Leaves everything not yet sent in the draft, including words still to land. */
  keep: () => void
  /** Finishes the recording and sends its words; `kept` reports whether any stayed behind. */
  finish: (send: (words: string) => Promise<boolean>, kept: (heard: boolean) => void) => void
}

/** One spoken turn: its words are held apart from the draft until the whole of them can be sent. */
export function startVoiceCallTurn(): VoiceCallTurn | null {
  let words = ''
  let closed = false
  let target: DictationComposerTarget | null = null
  const draft = (text: string): void => {
    if (target && text) {
      insertIntoDictationComposer(target, text)
    }
  }
  target = startCollectedDictation((text) => {
    if (closed) {
      draft(text)
    } else {
      words = appendDictationText(words, text)
    }
  })
  if (!target) {
    return null
  }
  const claimed = target
  const keep = (): void => {
    if (!closed) {
      closed = true
      draft(words)
    }
  }
  return {
    keep,
    finish: (send, kept) => {
      const giveUp = (): void => {
        if (!closed) {
          keep()
          kept(words !== '')
        }
      }
      const sendWords = (): void => {
        if (closed) {
          return
        }
        closed = true
        void send(words)
          .catch(() => false)
          .then((sent) => {
            if (!sent) {
              draft(words)
              kept(true)
            }
          })
      }
      if (!sendAfterCollectedDictation(claimed, sendWords, giveUp)) {
        giveUp()
      }
    }
  }
}
