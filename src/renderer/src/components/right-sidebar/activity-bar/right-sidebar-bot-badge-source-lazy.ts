import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { readInitialBadges } from './right-sidebar-bot-badges'

let read: typeof readInitialBadges | undefined

// The lazy service owns failures. A failed snapshot must not take down the whole sidebar.
export function initialBadges(...args: Parameters<typeof readInitialBadges>) {
  try {
    return read?.(...args)
  } catch {
    return undefined
  }
}

// The bot reads load only once a bot's workspace is shown, or warm once a bot is listed.
export const RightSidebarBotBadgeSource = lazyWithPreload(
  () =>
    import('./right-sidebar-bot-badges').then((module) => {
      read = module.readInitialBadges
      return {
        default: module.RightSidebarBotBadgeSource
      }
    }),
  { reloadKey: 'right-sidebar-bot-badges', canRecover: () => false }
)
