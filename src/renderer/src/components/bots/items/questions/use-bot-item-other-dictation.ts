import { useLayoutEffect, type RefObject } from 'react'
import { dictationSeparators } from '../../../../../../shared/speech/dictation/dictation-transcript-spacing'
import { registerDictationComposerTarget } from '../../../dictation/dictation-insertion-target'
import { useNativeChatDictation } from '../../../native-chat/composer/editor/use-native-chat-dictation'
import type { NativeChatComposerInput } from '../../../native-chat/composer/editor/native-chat-composer-input'

/** Dictation button state and target registration for the Needs-you "Other…" field. */
export function useBotItemOtherDictation({
  rowRef,
  fieldRef,
  active
}: {
  rowRef: RefObject<HTMLDivElement | null>
  fieldRef: RefObject<NativeChatComposerInput | null>
  active: boolean
}) {
  const dictation = useNativeChatDictation(fieldRef, false)

  useLayoutEffect(() => {
    const element = rowRef.current
    if (!active || !element) {
      return
    }
    return registerDictationComposerTarget(element, (raw) => {
      const input = fieldRef.current
      if (!input?.insertText || !element.isConnected || element.closest('fieldset')?.disabled) {
        return false
      }
      const text = raw.replace(/[\r\n\u2028\u2029]/g, ' ')
      const { value } = input
      // The editor keeps its selection while blurred.
      const start = input.selectionStart ?? value.length
      const { leading, trailing } = dictationSeparators(
        value.slice(0, start),
        text,
        value.slice(input.selectionEnd ?? start)
      )
      input.insertText(`${leading}${text}${trailing}`)
      const caret = start + leading.length + text.length
      input.setSelectionRange(caret, caret)
      return true
    })
  }, [active, fieldRef, rowRef])

  return { dictation, showButton: !dictation.dictationDisabled || dictation.isDictating }
}
