import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_AVATAR_SET_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'avatar', 'set'],
  summary: 'Set a bot’s picture from a description or an image file',
  usage: 'orca bot avatar set (--describe <text> | --file <path>) [--bot <name>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'describe', 'file', 'bot'],
  notes: [
    'Run from a bot’s chat it sets that bot’s own picture; a bot can change no other. --bot is for its owner’s terminal.',
    '--describe makes the picture with Codex, Grok or Antigravity signed in on the bot’s computer, preferring the one the picture picker last used. It can take a few minutes.',
    '--file takes a PNG or JPEG, cropped square from its center to 512 px. A host without an image encoder (a Node-only Orca server) takes only a square PNG of 512 to 2000 px, 2 MB or less.'
  ],
  examples: ['orca bot avatar set --describe "a friendly red fox wearing headphones"']
}
