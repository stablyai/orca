import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHATS_CLOSE_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'close'],
  summary: 'Close a finished chat tab owned by the calling bot',
  usage:
    'orca bot chats close <orca_session_id> [--expect-pane <id>] [--expect-updated-at <ms>] [--probe] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'id', 'expect-pane', 'expect-updated-at', 'probe'],
  booleanFlags: ['probe'],
  positionalArgs: ['id'],
  destructive: true,
  notes: [
    "Run from the bot's chat on its own host. Use the paneId from --probe and updatedAt from agent show to guard a later close.",
    'Chat history stays available for resume.',
    'Refused through a paired runtime: the bot token only works on its own host.'
  ]
}
