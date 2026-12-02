import { useAppStore } from '@/store'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'

// Gent-only: the page to return to lives here so the upstream store contract stays untouched.
let viewBeforeBots: Exclude<TopLevelView, 'bots'> = 'terminal'

export function openGentBotsScreen(): void {
  const { activeView, setActiveView, settings, updateSettings } = useAppStore.getState()
  if (activeView !== 'bots') {
    viewBeforeBots = activeView
  }
  // Gent's bot chats are messaging bubbles unless the owner already picked a message style.
  const appearance = settings?.nativeChatAppearance
  if (settings && appearance?.messageStyle === undefined) {
    void updateSettings({ nativeChatAppearance: { ...appearance, messageStyle: 'messaging' } })
  }
  setActiveView('bots')
}

export function closeGentBotsScreen(): void {
  useAppStore.getState().setActiveView(viewBeforeBots)
}
