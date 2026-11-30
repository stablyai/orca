import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { MobileDictationAutoSend } from '../dictation/mobile-dictation-auto-send'
import { subscribeMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { subscribeModalShown } from '../components/sheets/modal-shown-signal'
import { onPageAppInactive } from '../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'

// This screen's "Send when dictation ends", withdrawn whenever the user walks away from the chat it was dictated into.
export function useMobileSessionDictationAutoSend(
  connected: boolean,
  { conversation }: { readonly conversation: string },
  { isStarting: starting }: { readonly isStarting: boolean }
): MobileDictationAutoSend {
  const [autoSend] = useState(() => new MobileDictationAutoSend(subscribeMobileNativeChatDrafts))
  // Before any timer can fire, so a countdown never presses a Send that now goes elsewhere.
  useLayoutEffect(() => autoSend.sendsTo(conversation), [autoSend, conversation])
  // Leaving the screen keeps the dictation going, but its words land as a draft.
  useFocusEffect(useCallback(() => () => autoSend.withdraw(), [autoSend]))
  // A sheet, menu or viewer over the composer hides its Cancel, so the words stay a draft.
  useEffect(() => subscribeModalShown(autoSend.withdraw), [autoSend])
  const startingRef = useRef(starting)
  useLayoutEffect(() => {
    startingRef.current = starting
  }, [starting])
  // The shell's leave (iOS inactive, Android blur: the notification shade, the app switcher) hides
  // Cancel without hiding the page. The first microphone prompt leaves too, while the dictation starts.
  useEffect(
    () =>
      onPageAppInactive(() => {
        if (!startingRef.current) {
          autoSend.withdraw()
        }
      }),
    [autoSend]
  )
  // An older shell sends no leave; the page's own 'inactive' also covers the microphone prompt, so only
  // a backgrounded or locked phone counts.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        autoSend.withdraw()
      }
    })
    return () => subscription.remove()
  }, [autoSend])
  // A reconnect must not resume a send the drop interrupted.
  useEffect(() => {
    if (!connected) {
      autoSend.withdraw()
    }
  }, [autoSend, connected])
  return autoSend
}
