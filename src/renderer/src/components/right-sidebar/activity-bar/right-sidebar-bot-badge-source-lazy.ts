import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

// The bot reads load only once a bot's workspace is shown, or warm once a synced bot is listed.
export const RightSidebarBotBadgeSource = lazyWithPreload(
  () =>
    import('./right-sidebar-bot-badges').then((module) => ({
      default: module.RightSidebarBotBadgeSource
    })),
  { reloadKey: 'right-sidebar-bot-badges', canRecover: () => false }
)
