import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHAT_WORKSPACE_COMMAND: CommandSpec = {
  path: ['bot', 'chats', 'link-workspace'],
  summary: 'Place an existing project workspace under a bot chat',
  usage:
    'orca bot chats link-workspace <chat-id> --workspace <workspace-id> [--bot <name>] [--remove] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'workspace', 'remove'],
  positionalArgs: ['chat'],
  notes: [
    'Use the chat id from orca bot chats and the full workspace id from orca worktree list. The workspace stays in its project. Assigning it to a new chat of the same bot moves its sidebar entry. Use --remove to clear that chat’s placement.',
    'Run from the bot’s owner chat, or use --bot in your terminal.'
  ]
}
