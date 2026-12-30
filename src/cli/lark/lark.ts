// `orca lark`: Feishu / Lark registration on the shared chat-app CLI engine (local host delivery).
import {
  coreChatActionArgs,
  createChatAppHandlers,
  formatCoreActionResult,
  refViewLine
} from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'

export const LARK_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers<'pin'>({
  source: 'lark',
  command: 'lark',
  verbs: ['find', 'read', 'post', 'attach', 'react', 'edit', 'delete'],
  extraVerbs: ['pin'],
  actionArgs: async (verb, flags, cwd) =>
    verb === 'pin'
      ? flags.get('remove') === true
        ? { remove: true }
        : {}
      : coreChatActionArgs(verb, flags, cwd),
  formatResult: (verb, result) =>
    verb === 'pin'
      ? result.target
        ? refViewLine(result.target)
        : 'Done.'
      : formatCoreActionResult(verb, result),
  attachMode: 'local-file'
})
