import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHATS_CONTINUE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'continue'],
  summary: 'Push a native bot chat into your paired Feishu / Lark DM as a synced topic',
  usage:
    'orca bot chats continue [--chat <id>] [--bot <name>] [--channel lark] [--app-id <id>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'chat', 'bot', 'channel', 'app-id'],
  notes: [
    'Omit --chat from a bot chat to continue the current chat automatically.',
    'Pass --app-id <id> to target a specific Feishu or Lark app when multiple apps are connected to the same bot; omit it to pick the most recently active paired app.',
    'Sends a summary anchor card to the paired owner DM only (never groups), opens its topic thread, and binds the same session for bidirectional sync.'
  ],
  examples: [
    'orca bot chats continue',
    'orca bot chats continue --channel lark --app-id cli_0123456789abcdef',
    'orca bot chats continue --chat chat:11111111-1111-4111-8111-111111111111 --bot ranger --channel lark'
  ]
}
