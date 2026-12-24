import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHATS_PLACE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'place'],
  summary: "Show or set the chat that lists a worktree in the bot owner's sidebar",
  usage: 'orca bot chats place --bot <name> --worktree <id> [--chat <chat-id|auto>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'worktree', 'chat'],
  notes: [
    'Omit --chat to inspect. Pass a visible chat id from orca bot chats, or auto to follow new dispatches again. The worktree must already belong to this bot on its host.',
    'Only sidebar grouping changes; tasks, approvals and replies stay with their original chat.'
  ],
  examples: ['orca bot chats place --bot ranger --worktree <id> --chat auto']
}
