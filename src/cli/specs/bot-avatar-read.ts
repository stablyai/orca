import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_AVATAR_READ_SPEC: CommandSpec = {
  path: ['bot', 'avatar', 'read'],
  summary: "Copy a bot's uploaded avatar bytes to a local file",
  usage: 'orca bot avatar read --bot <name-or-id> --out <file> [--environment <server>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'out'],
  notes: [
    'Copies the stored bytes unchanged. The CLI checks the PNG header and size but does not decode the image.',
    'Reads the selected host through its existing workspace permission. --out is a new file on this computer; existing files are never overwritten.',
    'Mascots, emoji and bots without uploaded pictures have no PNG to export. Use bot list --json for their avatar metadata.'
  ]
}
