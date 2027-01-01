import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { notifyNativeChatComposerState } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import { noteNativeChatImeTyping } from '@/store/native-chat/mounted-composers/native-chat-composer-ime-hold'
import { useMacHangulSendChord } from '@/lib/text-input/ime/mac-hangul-send-chord'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useDeferredImeClear } from './use-deferred-ime-clear'

/** Keeps the draft and the editor's text the same, and leaves the text to the IME while it composes. */
export function useNativeChatComposerTextInput({
  draft,
  draftScopeKey,
  textareaRef,
  imeEnterGesture,
  composingSubmissionRef,
  onDraftChange,
  onImeSettled,
  replaysHangulChord
}: Pick<
  NativeChatComposerFieldProps,
  | 'draft'
  | 'draftScopeKey'
  | 'textareaRef'
  | 'imeEnterGesture'
  | 'composingSubmissionRef'
  | 'onDraftChange'
  | 'onImeSettled'
> & { replaysHangulChord: boolean }) {
  const [composing, setComposing] = useState(false)
  const deferredImeClear = useDeferredImeClear(composingSubmissionRef)
  const hangulChord = useMacHangulSendChord()
  // Remember the editor’s last draft because chip node views can flushSync a render before its onChange publishes.
  const editorDraftRef = useRef<string | null>(null)

  const settleImeValue = (element: NativeChatComposerInput): void => {
    if (deferredImeClear.settle(element, draftScopeKey)) {
      editorDraftRef.current = element.value
    }
    onImeSettled(element)
  }

  const change = useLatestHandler((input: NativeChatComposerInput) => {
    const value = input.value
    editorDraftRef.current = value
    onDraftChange(value, input)
  })
  const blur = useLatestHandler(() => {
    const compositionWasActive = imeEnterGesture.isComposing()
    imeEnterGesture.reset()
    setComposing(false)
    if (compositionWasActive) {
      settleImeValue(textareaRef.current!)
    }
    notifyNativeChatComposerState()
  })
  const compositionStart = useLatestHandler(() => {
    if (imeEnterGesture.isComposing()) {
      imeEnterGesture.setComposing(false)
      // Settle the interrupted composition before the new one takes browser ownership.
      flushSync(() => settleImeValue(textareaRef.current!))
    }
    noteNativeChatImeTyping(draftScopeKey, 'ime')
    deferredImeClear.begin(textareaRef.current!)
    imeEnterGesture.setComposing(true)
    setComposing(true)
  })
  const compositionEnd = useLatestHandler((event: React.CompositionEvent<HTMLDivElement>) => {
    noteNativeChatImeTyping(draftScopeKey, 'ime')
    const compositionWasActive = imeEnterGesture.isComposing()
    imeEnterGesture.setComposing(false)
    setComposing(false)
    if (compositionWasActive) {
      settleImeValue(textareaRef.current!)
    }
    notifyNativeChatComposerState()
    if (replaysHangulChord) {
      hangulChord.replayAfterCommit(event.nativeEvent, () => {
        if (textareaRef.current) {
          flushSync(() => settleImeValue(textareaRef.current!))
        }
      })
    }
  })

  // Browser owns the provisional value; React synchronizes drafts only between IME sessions.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    if (imeEnterGesture.isComposing()) {
      // Remember async send clears during composition so sent text cannot leak into the next message; other drafts still yield to IME.
      if (draft === '' && textarea.value !== '') {
        deferredImeClear.defer()
      }
      return
    }
    deferredImeClear.forget()
    if (draft !== editorDraftRef.current && textarea.value !== draft) {
      textarea.value = draft
    }
    editorDraftRef.current = draft
  }, [deferredImeClear, draft, imeEnterGesture, textareaRef])

  return {
    change,
    blur,
    composing,
    compositionStart,
    compositionEnd,
    ownsKeyDown: hangulChord.ownsKeyDown
  }
}
