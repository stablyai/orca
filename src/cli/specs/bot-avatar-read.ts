import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_AVATAR_READ_SPEC: CommandSpec = {
  path: ['bot', 'avatar', 'read'],
  summary: "Save a bot's uploaded picture as a local PNG",
  usage: 'orca bot avatar read --bot <name-or-id> --out <file> [--environment <server>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'out'],
  notes: [
    'Reads the selected host through its existing workspace permission. --out is a new file on this computer; existing files are never overwritten.',
    'Mascots, emoji and bots without uploaded pictures have no PNG to export. Use bot list --json for their avatar metadata.'
  ]
}
