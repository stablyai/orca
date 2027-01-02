import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_AVATAR_SPEC: CommandSpec = {
  path: ['bot', 'avatar'],
  summary: "Read a bot's avatar: its kind, reference, revision and uploaded image",
  usage: 'orca bot avatar --bot <name-or-id> [--environment <server>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot'],
  notes: [
    'Read-only. The bot is looked up on one host: this computer, or the paired server --environment names. Two hosts can have bots with the same name.',
    '--json prints botId, kind (upload, mascot, emoji or none), avatar (the stored reference, such as upload:<version> or mascot:<id>), avatarColor, avatarOutfit, revision and image.',
    'image is {mimeType, base64} for an uploaded picture and null otherwise: Orca draws mascots, emoji and initials itself.',
    'revision changes when the picture, color or outfit does, so it can key a cache.',
    'An uploaded picture whose file the host cannot read fails with bot_avatar_unavailable, and one that changed during the read with bot_avatar_changed. Cache neither. A picture stored by an older Orca under a reference that is not a content hash cannot be checked this way.'
  ],
  examples: ['orca bot avatar --bot ranger --environment my-server --json']
}
