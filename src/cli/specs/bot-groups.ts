import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const GROUP_SELECTOR_NOTE =
  'A group is named by its id or name from `orca bot group list`; a bot by its id or name from `orca bot list`. Repeat --bot for several.'

export const BOT_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'rename'],
    summary: "Change a bot's display name without changing its id or chats",
    usage: 'orca bot rename <bot> --name <new-name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'name'],
    positionalArgs: ['bot'],
    notes: [
      'Select a bot by id or name on the host the command reaches; use --environment for a paired server.',
      'The name is used by name-based bot addresses; the bot id and its chats stay the same.'
    ],
    examples: ['orca bot rename Scout --name "Release Scout"']
  },
  {
    path: ['bot', 'group', 'list'],
    summary: 'List bot groups and who is in each',
    usage: 'orca bot group list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Lists the groups on the host the command reaches; use --environment for a paired server.'
    ]
  },
  {
    path: ['bot', 'group', 'create'],
    summary: 'Create a bot group room with existing bots as its first members',
    usage: 'orca bot group create <name> --bot <bot>... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'bot'],
    repeatableFlags: ['bot'],
    positionalArgs: ['name'],
    notes: [
      GROUP_SELECTOR_NOTE,
      'Use `orca bot create --offer` to propose a new bot; a group only takes bots that already exist on this host.',
      'The owner manages groups; a bot asked to set up a team can run this after the owner agrees.'
    ],
    examples: ['orca bot group create "Release Crew" --bot scout --bot reviewer']
  },
  {
    path: ['bot', 'group', 'add'],
    summary: 'Add bots to an existing bot group room',
    usage: 'orca bot group add <group> --bot <bot>... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'bot'],
    repeatableFlags: ['bot'],
    positionalArgs: ['group'],
    notes: [GROUP_SELECTOR_NOTE],
    examples: ['orca bot group add "Release Crew" --bot docs']
  },
  {
    path: ['bot', 'group', 'remove'],
    summary: 'Remove bots from a bot group room, keeping at least one member',
    usage: 'orca bot group remove <group> --bot <bot>... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'bot'],
    repeatableFlags: ['bot'],
    positionalArgs: ['group'],
    notes: [GROUP_SELECTOR_NOTE]
  },
  {
    path: ['bot', 'group', 'rename'],
    summary: 'Rename a bot group room',
    usage: 'orca bot group rename <group> --name <new-name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'name'],
    positionalArgs: ['group'],
    notes: [GROUP_SELECTOR_NOTE]
  },
  {
    path: ['bot', 'group', 'delete'],
    summary: 'Delete a bot group room and its history',
    usage: 'orca bot group delete <group> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group'],
    positionalArgs: ['group'],
    destructive: true,
    notes: [GROUP_SELECTOR_NOTE, 'The group room and its threads are removed; the bots in it stay.']
  }
]
