import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { MobileDictationAutoSend } from '../dictation/mobile-dictation-auto-send'
import { subscribeMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { subscribeModalShown } from '../components/sheets/modal-shown-signal'

// This screen's "Send when dictation ends", withdrawn whenever the user walks away from the chat it was dictated into.
export function useMobileSessionDictationAutoSend(
  connected: boolean,
  conversation: string
): MobileDictationAutoSend {
  const [autoSend] = useState(() => new MobileDictationAutoSend(subscribeMobileNativeChatDrafts))
  // Before any timer can fire, so a countdown never presses a Send that now goes elsewhere.
  useLayoutEffect(() => autoSend.sendsTo(conversation), [autoSend, conversation])
  // Leaving the screen keeps the dictation going, but its words land as a draft.
  useFocusEffect(useCallback(() => () => autoSend.withdraw(), [autoSend]))
  // A sheet, menu or viewer over the composer hides its Cancel, so the words stay a draft.
  useEffect(() => subscribeModalShown(autoSend.withdraw), [autoSend])
  // 'inactive' also covers the first microphone prompt, so only a backgrounded or locked phone counts.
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
