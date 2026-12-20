import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CHATS_CLOSE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'close'],
  summary: 'Close finished bot side chats, retaining their history',
  usage: 'orca bot chats close <chat-id>... [--bot <name>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat'],
  positionalArgs: ['chat'],
  variadicPositional: true,
  repeatableFlags: ['chat'],
  notes: [
    'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.',
    'Run only after explicit owner approval. Only the owner-token local CLI and the in-process desktop may close; teammate/shared and all paired callers are refused because a paired credential does not prove a person. A bot agent may close only its own bot’s chats; --bot another bot is refused.',
    'Closes each eligible chat in order and reports every id. Home, current, group, linked, automation-bound, subscribed, active, unfinished, or uncertain chats are refused without hiding other results; an already closed chat is idempotent.',
    'Non-destructive: closed chats disappear from the default bot chats list, remain closed:true in bot chats --all, and stay readable with orca agent read.'
  ],
  examples: ['orca bot chats close chat:orca_session_id:2f9e... --bot ranger']
}
