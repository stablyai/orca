import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

// Listed in bot.ts, which would pass the max-lines limit with this spec inline.
export const BOT_SET_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'set'],
  summary: 'Set the model or reasoning effort an existing bot uses, or the bot it reports to',
  usage:
    'orca bot set --bot <name> [--model <id>] [--effort <level>] [--reports-to <bot|owner>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'model', 'effort', 'reports-to'],
  notes: [
    'Pass --model, --effort, --reports-to or several. A choice you leave out keeps its current value.',
    '--bot and --reports-to are looked up on the Orca this command reaches: this machine unless --environment, ORCA_ENVIRONMENT or a pairing code selects another. Keep the host selection `orca bot list` was read with. A bot that list shows with an "On:" line lives on that paired server: select that server instead, or a different bot with the same name may be changed.',
    'On hosts that sync bot settings to open chats, chats using the bot’s defaults pick up the change on their next turn.',
    '--reports-to takes another bot on the same computer, by name or id, or `owner` to clear it. `owner` clears in any letter case; `bot:<name or id>` always names a bot, so `bot:owner` is the bot with that name or id. `orca bot list` shows the result as "Reports to" and "Reports".',
    'Lines stay one level deep: a bot set to report to one that itself reports to another is filed under the top of that line, and its own reports move there with it. A loop, such as a bot reporting to one of its own reports, is refused.',
    'A reporting line only says how the bots are organized. It gives neither bot any permission over the other, and any agent on the computer may change it.'
  ],
  examples: [
    'orca bot set --bot reviewer --reports-to "pr lead"',
    'orca bot set --bot reviewer --reports-to owner'
  ]
}
