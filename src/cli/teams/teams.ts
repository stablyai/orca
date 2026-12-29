// `orca teams`: Microsoft Teams registration on the shared chat-app CLI engine.
import { createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'

export const TEAMS_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers({
  source: 'teams',
  command: 'teams',
  verbs: ['find', 'read', 'post', 'react']
})
