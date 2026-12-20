// `orca lark`: Feishu / Lark registration on the shared chat-app CLI engine (local host delivery).
import { CORE_CHAT_VERBS } from '../../shared/connectors/chat-app-registry'
import { createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'

export const LARK_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers({
  source: 'lark',
  command: 'lark',
  verbs: CORE_CHAT_VERBS,
  attachMode: 'local-file'
})
