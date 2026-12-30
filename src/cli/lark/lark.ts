// `orca lark`: Feishu / Lark registration on the shared chat-app CLI engine (local host delivery).
import { coreChatActionArgs, createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'

export const LARK_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers<'pin'>({
  source: 'lark',
  command: 'lark',
  verbs: ['find', 'read', 'post', 'attach', 'react', 'edit', 'delete'],
  extraVerbs: ['pin'],
  actionArgs: async (verb, flags, cwd) => {
    if (verb === 'pin') {
      return flags.get('remove') === true ? { remove: true } : {}
    }
    const args = await coreChatActionArgs(verb, flags, cwd)
    return verb === 'post' && flags.get('everyone') === true ? { ...args, everyone: true } : args
  },
  attachMode: 'local-file'
})
