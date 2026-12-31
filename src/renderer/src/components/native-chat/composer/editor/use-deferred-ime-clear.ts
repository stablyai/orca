import { useMemo, useRef, type RefObject } from 'react'
import {
  textLeftAfterImeClear,
  type ImeCompositionBase
} from '@/lib/text-input/ime/ime-composed-segment'
import type { NativeChatComposerInput } from './native-chat-composer-input'

/** Sent text a composition still holds, and the draft it was sent from. */
export type ImeDeferredSubmission = { scopeKey: string; text: string }

/** Holds a draft clear that arrives while an IME composition owns the field, until it settles. */
export function useDeferredImeClear(submissionRef?: RefObject<ImeDeferredSubmission | null>) {
  const baseRef = useRef<ImeCompositionBase>({ text: '', start: 0, end: 0 })
  const pendingRef = useRef(false)

  return useMemo(
    () => ({
      begin: ({ value: text, selectionStart, selectionEnd }: NativeChatComposerInput): void => {
        baseRef.current = {
          text,
          start: selectionStart ?? text.length,
          end: selectionEnd ?? text.length
        }
        if (submissionRef) {
          submissionRef.current = null
        }
      },
      defer: (): void => {
        pendingRef.current = true
      },
      forget: (): void => {
        pendingRef.current = false
      },
      /** True when the pending clear changed the field. */
      settle: (input: NativeChatComposerInput, scopeKey: string): boolean => {
        if (!pendingRef.current) {
          return false
        }
        pendingRef.current = false
        const submission = submissionRef?.current
        const left = textLeftAfterImeClear(
          baseRef.current,
          input.value,
          submission?.scopeKey === scopeKey ? submission.text : null
        )
        // Empty first: that is the dropped clear, so Undo forgets the sent text here too.
        input.value = ''
        input.value = left.value
        input.setSelectionRange(left.caret, left.caret)
        return true
      }
    }),
    [submissionRef]
  )
}
