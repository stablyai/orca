import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const GROUP_ACCESS =
  'Requires “Allow CLI access to group chats” in Orca Settings → Bots on the host that owns the group.'
const GROUP_SELECTOR =
  'A group selector is its ID or an unambiguous name from `orca bot group list`.'
const GROUP_THREAD = 'Pass --thread with an ID from `orca bot group show` to use a thread.'

export const BOT_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'group', 'list'],
    summary: 'List Bot group chats on the selected Orca host',
    usage: 'orca bot group list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Use --environment to select a paired Orca host.']
  },
  {
    path: ['bot', 'group', 'show'],
    summary: 'Show a group chat and list its members and threads',
    usage: 'orca bot group show <group> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group'],
    notes: [GROUP_SELECTOR]
  },
  {
    path: ['bot', 'group', 'create'],
    summary: 'Create a group chat with bots on the selected host',
    usage:
      'orca bot group create --name <name> --bot <name-or-id> [--bot <name-or-id>]... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'bot'],
    repeatableFlags: ['bot'],
    notes: ['Repeat --bot for each local member.', GROUP_ACCESS],
    examples: ['orca bot group create --name Release --bot Builder --bot Reviewer']
  },
  {
    path: ['bot', 'group', 'rename'],
    summary: 'Rename a Bot group chat',
    usage: 'orca bot group rename <group> --name <name> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'name'],
    notes: [GROUP_SELECTOR, GROUP_ACCESS]
  },
  {
    path: ['bot', 'group', 'add-member'],
    summary: 'Add a Bot as a member of a group chat',
    usage: 'orca bot group add-member <group> --bot <name-or-id> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'bot'],
    notes: [GROUP_SELECTOR, 'Choose a bot on the group’s host.', GROUP_ACCESS]
  },
  {
    path: ['bot', 'group', 'remove-member'],
    destructive: true,
    summary: 'Remove a Bot’s membership from one group chat',
    usage: 'orca bot group remove-member <group> --bot <name-or-id> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'bot'],
    notes: [GROUP_SELECTOR, 'The bot keeps its own chats and other memberships.', GROUP_ACCESS]
  },
  {
    path: ['bot', 'group', 'read'],
    summary: 'Read a page of posts and replies from a Bot group chat',
    usage: 'orca bot group read <group> [--thread <id>] [--before <sequence>] [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'thread', 'before'],
    notes: [
      GROUP_SELECTOR,
      GROUP_THREAD,
      'For earlier posts, pass the printed cursor or JSON `result.nextBeforeSequence` as --before.',
      GROUP_ACCESS
    ]
  },
  {
    path: ['bot', 'group', 'send'],
    summary: 'Post a message into a Bot group chat as its owner',
    usage:
      'orca bot group send <group> (--text <text> | --text-file <path|->) [--thread <id>] [--message-id <uuid>] [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'thread', 'text', 'text-file', 'message-id'],
    notes: [
      GROUP_SELECTOR,
      GROUP_THREAD,
      'Use --text-file - to read stdin. To retry a send after a lost response, use the same message ID and text.',
      GROUP_ACCESS
    ]
  },
  {
    path: ['bot', 'group', 'new-thread'],
    summary: 'Open a fresh thread in a Bot group chat',
    usage: 'orca bot group new-thread <group> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group'],
    notes: [GROUP_SELECTOR, GROUP_ACCESS]
  },
  {
    path: ['bot', 'group', 'rename-thread'],
    summary: 'Rename a thread in a Bot group chat',
    usage: 'orca bot group rename-thread <group> --thread <id> --name <name> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'thread', 'name'],
    notes: [GROUP_SELECTOR, GROUP_THREAD, GROUP_ACCESS]
  },
  {
    path: ['bot', 'group', 'stop'],
    summary: 'Request a stop for the local bots in a group conversation',
    usage: 'orca bot group stop <group> [--thread <id>] [--bot <name-or-id>] [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'thread', 'bot'],
    notes: [
      GROUP_SELECTOR,
      GROUP_THREAD,
      'Omit --bot to stop all local members in the selected conversation.',
      GROUP_ACCESS
    ]
  },
  {
    path: ['bot', 'group', 'delete'],
    destructive: true,
    summary: 'Delete a Bot group chat, including its threads and history',
    usage: 'orca bot group delete <group> [--json]',
    positionalArgs: ['group'],
    allowedFlags: [...GLOBAL_FLAGS, 'group'],
    notes: [GROUP_SELECTOR, GROUP_ACCESS]
  }
]

export const BOT_FOLDER_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'folder', 'list'],
    summary: 'List the selected host’s Bot sidebar folders and placements',
    usage: 'orca bot folder list [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['bot', 'folder', 'create'],
    summary: 'Create a folder in the Bots sidebar',
    usage: 'orca bot folder create --name <name> [--parent <folder-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'parent'],
    notes: ['Use --parent with an ID from `orca bot folder list` to create a subfolder.']
  },
  {
    path: ['bot', 'folder', 'rename'],
    summary: 'Rename a Bot sidebar folder',
    usage: 'orca bot folder rename <folder-id> --name <name> [--json]',
    positionalArgs: ['folder'],
    allowedFlags: [...GLOBAL_FLAGS, 'folder', 'name']
  },
  {
    path: ['bot', 'folder', 'move'],
    summary: 'Move a folder under another folder or to the sidebar root',
    usage: 'orca bot folder move <folder-id> (--parent <folder-id> | --root) [--json]',
    positionalArgs: ['folder'],
    allowedFlags: [...GLOBAL_FLAGS, 'folder', 'parent', 'root'],
    booleanFlags: ['root']
  },
  {
    path: ['bot', 'folder', 'place'],
    summary: 'Set where a Bot’s main entry or a group appears in the sidebar',
    usage:
      'orca bot folder place <entry-id> (--folder <folder-id> | --root | --automatic) [--json]',
    positionalArgs: ['entry'],
    allowedFlags: [...GLOBAL_FLAGS, 'entry', 'folder', 'root', 'automatic'],
    booleanFlags: ['root', 'automatic'],
    notes: [
      'Use a Bot or group ID from `orca bot list --json` or `orca bot group list`. A qualified <host-id>/<entry-id> selects a row for another host in this sidebar.',
      '--root pins the entry at the sidebar root. --automatic clears the explicit placement so the entry follows its group membership.'
    ]
  },
  {
    path: ['bot', 'folder', 'delete'],
    destructive: true,
    summary: 'Delete a Bot sidebar folder and move its contents up one level',
    usage: 'orca bot folder delete <folder-id> [--json]',
    positionalArgs: ['folder'],
    allowedFlags: [...GLOBAL_FLAGS, 'folder']
  }
]
