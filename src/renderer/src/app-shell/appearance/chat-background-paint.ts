import { useEffect } from 'react'
import { useAppStore } from '../../store'
import { nativeChatCustomBackground } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'

const CHAT_BACKGROUND_OVERRIDE_TOKEN = '--chat-background-override'
const CHAT_CANVAS_MIX_TOKEN = '--chat-canvas-mix'

type ChatBackgroundRoot = {
  style: Pick<CSSStyleDeclaration, 'setProperty' | 'removeProperty'>
}

/** Paints a chosen chat background on the root, or returns the chat to the theme's color. */
export function applyChatBackground(
  color: string | undefined,
  root: ChatBackgroundRoot = document.documentElement
): void {
  if (!color) {
    root.style.removeProperty(CHAT_BACKGROUND_OVERRIDE_TOKEN)
    root.style.removeProperty(CHAT_CANVAS_MIX_TOKEN)
    return
  }
  root.style.setProperty(CHAT_BACKGROUND_OVERRIDE_TOKEN, color)
  // Why: dark themes lift the canvas off the app background; a chosen color shows exactly as picked.
  root.style.setProperty(CHAT_CANVAS_MIX_TOKEN, '0%')
}

/** Keeps the chat background chosen for the painted mode on every window's root. */
export function useChatBackgroundPaint(dark: boolean): void {
  const color = useAppStore((s) =>
    nativeChatCustomBackground(s.settings?.nativeChatAppearance, dark ? 'dark' : 'light')
  )
  useEffect(() => {
    applyChatBackground(color)
  }, [color])
}
