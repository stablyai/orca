import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_BUDGET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'budget'],
    summary: 'Read a bot’s daily estimated-cost budget, coverage and next reset',
    usage: 'orca bot budget --bot <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Read-only. Only the owner can change the budget in Orca settings.',
      'The basis is estimated API-equivalent USD cost. Already admitted work may exceed the threshold.',
      'Missing or unpriced usage blocks new protected work instead of being counted as zero.'
    ]
  }
]
