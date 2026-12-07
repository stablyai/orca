import { useEffect } from 'react'
import { useAppStore } from '../../store'
import { nativeChatCustomBackground } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'

const CHAT_BACKGROUND_OVERRIDE_TOKEN = '--chat-background-override'
const CHAT_CANVAS_LIFT_TOKEN = '--chat-canvas-lift'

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
    root.style.removeProperty(CHAT_CANVAS_LIFT_TOKEN)
    return
  }
  root.style.setProperty(CHAT_BACKGROUND_OVERRIDE_TOKEN, color)
  // Why a separate token: dark themes lift the canvas off the app background, and a chosen color
  // shows exactly as picked, while --chat-canvas-mix keeps the theme's lift for the settings swatch.
  root.style.setProperty(CHAT_CANVAS_LIFT_TOKEN, '0%')
}

/** Keeps the chat background chosen for the painted mode on every window's root. */
export function useChatBackgroundPaint(dark: boolean): void {
  const color = useAppStore((s) => {
    const appearance = s.settings?.nativeChatAppearance
    // Why: Match terminal interface owns the chat colors, even where the app theme matches too.
    return appearance?.matchTerminalInterface
      ? undefined
      : nativeChatCustomBackground(appearance, dark ? 'dark' : 'light')
  })
  useEffect(() => {
    applyChatBackground(color)
  }, [color])
}
