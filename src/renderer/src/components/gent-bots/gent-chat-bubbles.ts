// The Gent look of a bot's chat (bubbles in the bot's colour) is Orca's "Messaging" message style, which is
// opt-in. Gent turns it on once per window profile; a later switch back to Default in Settings stays.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { writeNativeChatAppearance } from '../native-chat/appearance/native-chat-appearance-write'

const TURNED_ON_KEY = 'gent.chat.bubblesTurnedOn'

export function useGentChatBubblesOnce(): void {
  const loaded = useAppStore((state) => state.settings != null)
  useEffect(() => {
    if (!loaded || window.localStorage.getItem(TURNED_ON_KEY)) {
      return
    }
    void writeNativeChatAppearance((current) =>
      current?.messageStyle ? current : { ...current, messageStyle: 'messaging' }
    ).then(() => window.localStorage.setItem(TURNED_ON_KEY, '1'))
  }, [loaded])
}
