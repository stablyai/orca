import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const BOT_SHOW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'show'],
    summary:
      'Show a bot’s agent, its fallback mode and agents in order with each one’s model and effort, and the last agent a usage limit moved it to',
    usage: 'orca bot show --bot <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Set the fallback with `orca bot set --bot <name> --fallback <shared|none|agent[:model[@effort]],…>`. The shared Bot chats list is edited in Orca Settings > Agents.'
    ]
  }
]
