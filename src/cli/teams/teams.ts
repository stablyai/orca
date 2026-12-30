// `orca teams`: Microsoft Teams registration on the shared chat-app CLI engine.
import { coreChatActionArgs, createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'
import { cardPostArgs } from '../slack/slack-action-args'

export const TEAMS_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers({
  source: 'teams',
  command: 'teams',
  verbs: ['find', 'read', 'post', 'react'],
  actionArgs: (verb, flags, cwd) =>
    verb === 'post' && flags.has('card-file')
      ? cardPostArgs(flags, cwd)
      : coreChatActionArgs(verb, flags, cwd)
})
