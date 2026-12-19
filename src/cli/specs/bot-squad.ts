import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_SQUAD_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'squad', 'list'],
    summary: 'List named Squads organizing bots in the Bots sidebar',
    usage: 'orca bot squad list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Squads organize bots into collapsible teams; deleting a Squad preserves all member bots.'
    ]
  },
  {
    path: ['bot', 'squad', 'create'],
    summary: 'Create a named Squad and optionally assign bots to it',
    usage: 'orca bot squad create --name <name> [--bot <selector>]... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'bot'],
    repeatableFlags: ['bot'],
    notes: [
      'Each bot belongs to at most one Squad; assigning a bot moves it out of its previous Squad.'
    ]
  },
  {
    path: ['bot', 'squad', 'rename'],
    summary: 'Rename an existing Squad',
    usage: 'orca bot squad rename --squad <name|id> --name <new-name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'squad', 'name']
  },
  {
    path: ['bot', 'squad', 'delete'],
    summary: 'Delete a Squad while keeping all of its member bots at the top level',
    usage: 'orca bot squad delete --squad <name|id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'squad']
  },
  {
    path: ['bot', 'squad', 'assign'],
    summary: 'Move a bot into a Squad or back to the top level (--none)',
    usage: 'orca bot squad assign --bot <selector> (--squad <name|id> | --none) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'squad', 'none'],
    booleanFlags: ['none']
  }
]
