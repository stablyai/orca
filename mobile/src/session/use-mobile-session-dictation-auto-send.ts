import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { MobileDictationAutoSend } from '../dictation/mobile-dictation-auto-send'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { MobileDictationScreenRoute } from './mobile-screen-dictation-scope'
import { subscribeMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-table'
import { subscribeModalShown } from '../components/sheets/modal-shown-signal'
import { onPageAppInactive } from '../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'

// This screen's "Send when dictation ends", withdrawn whenever the user walks away from the chat it was
// dictated into, and its Stop: a tap, so the user is back even if the app left meanwhile. Null on a
// screen with no Send for it to press.
export function useMobileSessionDictationAutoSend(
  connState: ConnectionState,
  route: Pick<MobileDictationScreenRoute, 'conversation' | 'sendsWhenDictationEnds'>,
  stopDictation: () => void
): readonly [MobileDictationAutoSend | null, () => void] {
  const { conversation } = route
  const [autoSend] = useState(() =>
    route.sendsWhenDictationEnds
      ? new MobileDictationAutoSend({
          drafts: subscribeMobileNativeChatDrafts,
          // A sheet, menu or viewer over the composer hides its Cancel, so the words stay a draft.
          modalShown: subscribeModalShown,
          // The notification shade or app switcher hides Cancel without hiding the page.
          appLeaves: onPageAppInactive
        })
      : null
  )
  // Before any timer can fire, so a countdown never presses a Send that now goes elsewhere.
  useLayoutEffect(() => autoSend?.sendsTo(conversation), [autoSend, conversation])
  // Leaving the screen keeps the dictation going, but its words land as a draft.
  useFocusEffect(useCallback(() => autoSend?.withdraw, [autoSend]))
  // An older shell sends no leave; the page's own 'inactive' also covers the microphone prompt, so only
  // a backgrounded or locked phone counts.
  useEffect(() => {
    if (!autoSend) {
      return
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        autoSend.withdraw()
      }
    })
    return () => subscription.remove()
  }, [autoSend])
  // A reconnect must not resume a send the drop interrupted.
  const connected = connState === 'connected'
  useEffect(() => {
    if (!connected) {
      autoSend?.withdraw()
    }
  }, [autoSend, connected])
  const stop = useCallback(() => {
    autoSend?.present()
    stopDictation()
  }, [autoSend, stopDictation])
  return [autoSend, stop]
}
