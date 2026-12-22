import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHAT_CLEANUP: CommandSpec = {
  path: ['bot', 'chats', 'cleanup'],
  summary: 'Preview old closed chats for deletion in bot settings',
  usage: 'orca bot chats cleanup --bot <name-or-id> [--hours <hours>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'hours'],
  notes: [
    'Preview only. Shows up to 50 eligible closed chats, oldest first, inactive for more than 24 hours by default. Home, open, busy, linked and /clear chats are protected.',
    'In Orca, open the bot’s settings → Clean up chats, preview the same age, select chats and confirm. This permanently deletes saved Orca history. Provider transcripts remain.'
  ]
}
