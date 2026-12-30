// `orca lark`: Feishu / Lark registration on the shared chat-app CLI engine (local host delivery).
import { createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'

export const LARK_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers({
  source: 'lark',
  command: 'lark',
  verbs: ['find', 'read', 'post', 'attach', 'react', 'edit', 'delete'],
  attachMode: 'local-file'
})
