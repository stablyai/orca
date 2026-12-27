// `orca discord`: Discord registration on the shared chat-app CLI engine.
import { createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'

export const DISCORD_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers({
  source: 'discord',
  command: 'discord',
  verbs: ['read']
})
