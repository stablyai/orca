import { useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import type { MobileNativeChatSendIntent } from '../delivery/mobile-native-chat-send'
import { readMobileNativeChatDraftText } from '../drafts/mobile-native-chat-draft-store'
import { readMobileNativeChatBoxQuestion } from '../drafts/mobile-native-chat-draft-table'
import { MobileNativeChatComposerHiddenContext } from '../MobileNativeChatComposerSlot'

const NO_COUNTDOWN = () => null
const NO_SUBSCRIPTION = () => () => {}
const NOTHING_TO_WITHDRAW = () => {}
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta'])

export function useMobileDictationAutoSendWithdraw(): () => void {
  return useContext(MobileDictationLiveContext)?.autoSend?.withdraw ?? NOTHING_TO_WITHDRAW
}

export function useMobileNativeChatComposerAutoSend(draftScopeKey: string | null | undefined) {
  const autoSend = useContext(MobileDictationLiveContext)?.autoSend ?? null
  const countdown = useSyncExternalStore(
    autoSend?.subscribe ?? NO_SUBSCRIPTION,
    autoSend?.getSnapshot ?? NO_COUNTDOWN
  )
  const withdraw = useMobileDictationAutoSendWithdraw()
  return {
    countdown: countdown?.scope === draftScopeKey ? countdown : null,
    withdraw,
    // A hardware key can move the caret with no text change, touch or focus, so any key but a modifier takes over.
    press: (key: string | null): void => {
      if (key === null || !MODIFIER_KEYS.has(key)) {
        withdraw()
      }
    },
    takeOver:
      <Args extends unknown[]>(handler: (...args: Args) => void) =>
      (...args: Args): void => {
        withdraw()
        handler(...args)
      },
    // Focus moving elsewhere on the page takes over; the whole page losing focus (the shade, a system
    // prompt) is the app leaving, which a later Stop tap may answer.
    blur: (handler: () => void) => (): void => {
      if (typeof document === 'undefined' || document.hasFocus()) {
        withdraw()
      }
      handler()
    }
  }
}

// A queued-message edit has no Send slot, so it never sends on its own.
export function useMobileNativeChatSendWhenDictationEnds(
  draftScopeKey: string | null | undefined,
  onSend: (intent?: MobileNativeChatSendIntent, keepFocus?: boolean) => void,
  // A Send an agent prompt holds would refuse the countdown's send, so none starts and a running one ends.
  sendHeld: boolean
): (intent?: MobileNativeChatSendIntent, keepFocus?: boolean) => void {
  const autoSend = useContext(MobileDictationLiveContext)?.autoSend ?? null
  const hidden = useContext(MobileNativeChatComposerHiddenContext)
  const sendRef = useRef(onSend)
  useLayoutEffect(() => {
    sendRef.current = onSend
  })
  // A layout effect, so the commit that hides, holds or unmounts this composer also revokes its Send before any timer runs.
  useLayoutEffect(() => {
    if (!autoSend || !draftScopeKey || sendHeld || hidden) {
      return
    }
    // Writes outside the field's own handlers, like a queued edit's returned text, take over too, and so
    // does the box switching between a question's answer and the chat's message.
    return autoSend.register(
      draftScopeKey,
      () => sendRef.current(),
      () => ({
        question: readMobileNativeChatBoxQuestion(draftScopeKey),
        text: readMobileNativeChatDraftText(draftScopeKey)
      })
    )
  }, [autoSend, draftScopeKey, sendHeld, hidden])
  return (intent, keepFocus) => {
    autoSend?.withdraw()
    onSend(intent, keepFocus)
  }
}
