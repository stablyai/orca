import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const flags = (...names: string[]) => [...CLI_GLOBAL_FLAGS, 'account', ...names]
const ACCOUNT =
  'Uses the Google account connected on the selected host; --account chooses one. A bot needs its owner to enable Google.'
const FILE =
  'Give the file id or a Google Drive, Docs or Sheets link. A shortcut names the shortcut itself, not its target.'

export const GOOGLE_DRIVE_ACTION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['drive', 'shortcut'],
    summary: 'Create a Drive shortcut to an existing file or folder',
    usage:
      'orca drive shortcut <file> [--name <name>] [--folder <folder>] [--account <email>] [--json]',
    allowedFlags: flags('ref', 'name', 'folder'),
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      'Creates a shortcut in My Drive unless --folder is given, using the target name unless --name is given. Choose an original file or folder, not another shortcut. The target stays in place and its access permissions are unchanged.'
    ],
    examples: ['orca drive shortcut 1AbC…xyz --folder "Project links"']
  },
  {
    path: ['drive', 'restore'],
    summary: 'Restore a Drive file from the trash',
    usage: 'orca drive restore <file> [--account <email>] [--json]',
    allowedFlags: flags('ref'),
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      FILE,
      'Find a trashed file with orca drive search --trashed. Restores the same file id and content; permanently deleted files cannot be restored. For an indirectly trashed child, restore its trashed parent folder.'
    ],
    examples: ['orca drive search "budget" --trashed', 'orca drive restore 1AbC…xyz']
  },
  {
    path: ['drive', 'trash'],
    summary: 'Move a Drive file or folder to the trash',
    usage: 'orca drive trash <file> [--account <email>] [--json]',
    allowedFlags: flags('ref'),
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      FILE,
      'Google enforces ownership and shared-drive permissions. This moves the file to Drive trash; it does not permanently delete it. Use orca drive restore while it remains in the trash.'
    ],
    examples: ['orca drive trash 1AbC…xyz']
  },
  {
    path: ['drive', 'copy'],
    summary: 'Copy a Drive file without downloading it',
    usage: 'orca drive copy <file> <name> [--folder <folder>] [--account <email>] [--json]',
    allowedFlags: flags('ref', 'name', 'folder'),
    positionalArgs: ['ref', 'name'],
    notes: [
      ACCOUNT,
      FILE,
      'Creates a separate file with the new name, in My Drive unless --folder is given. The source is unchanged. Folder trees cannot be copied. Permissions follow Google’s destination-folder rules.'
    ],
    examples: ['orca drive copy 1AbC…xyz "Budget working copy" --folder "Finance"']
  },
  {
    path: ['drive', 'rename'],
    summary: 'Rename a Drive file or folder',
    usage: 'orca drive rename <file> <name> [--account <email>] [--json]',
    allowedFlags: flags('ref', 'name'),
    positionalArgs: ['ref', 'name'],
    notes: [
      ACCOUNT,
      FILE,
      'Changes only the name; the file id, contents, parents and sharing stay the same.'
    ],
    examples: ['orca drive rename 1AbC…xyz "Final budget"']
  }
]
