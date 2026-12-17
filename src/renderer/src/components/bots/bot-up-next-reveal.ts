// The bot row's Up next count: opens the bot's Activity panel at Up next, which flashes as Start's composer does.
import { useState } from 'react'
import {
  glowNativeChatComposer,
  useNativeChatComposerGlow
} from '@/components/native-chat/native-chat-composer-glow'
import { useAppStore } from '@/store'

export function botUpNextGlowScope(botId: string): string {
  return `bot-up-next:${botId}`
}

/** Call once the bot's page is open: the panel it reveals is the open bot's. */
export function revealBotUpNext(botId: string): void {
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-activity')
  setRightSidebarOpen(true)
  glowNativeChatComposer(botUpNextGlowScope(botId))
}

/** Whether the bot's Suggestions are flashing from a reveal; `onReveal` runs as each one starts. */
export function useBotUpNextReveal(botId: string, onReveal: () => void): boolean {
  const glowing = useNativeChatComposerGlow(botUpNextGlowScope(botId))
  // False at first, so a panel opened by the reveal runs it too.
  const [wasGlowing, setWasGlowing] = useState(false)
  if (glowing !== wasGlowing) {
    setWasGlowing(glowing)
    if (glowing) {
      onReveal()
    }
  }
  return glowing
}
