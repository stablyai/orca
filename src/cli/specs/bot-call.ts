import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CALL_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'call'],
    summary: "Ring this bot's owner in Orca for a voice call in this chat",
    usage: 'orca bot call [--message <text>] [--no-wait] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'message', 'no-wait'],
    booleanFlags: ['no-wait'],
    notes: [
      "Run from the bot's chat. Accepting opens the chat on a voice call that speaks --message first.",
      'Waits until the owner accepts or declines, or 45 seconds pass (missed); --no-wait returns once it rings.',
      'One ring a minute per bot; muted notifications ring no one.'
    ]
  }
]
