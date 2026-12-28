import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const FOLDER_WORKSPACE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['folder-workspace', 'create'],
    summary: "Create a folder workspace in a project group's folder",
    rootHelp: { section: 'Projects' },
    usage:
      'orca folder-workspace create --project-group <id|name|current> [--name <name>] [--retry-request <requestId>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'project-group', 'name', 'retry-request'],
    notes: [
      "A folder workspace opens the project group's own folder, like the sidebar's Create Folder Workspace. It is not a Git checkout; use `orca worktree create` for that.",
      '--project-group takes a group id or an unambiguous group name. Run `orca project-group list` to see them.',
      '`current` means the project group of the folder workspace whose terminal runs the command, and works only from such a terminal on this machine.',
      'If a create times out, rerun the recovery command from the error with its stable project-group id and `--retry-request <requestId>`; it replays only a retained receipt and never creates another workspace.',
      'Pass the new workspace as `--parent-worktree folder:<id>` to `orca worktree create` to attach worktrees to it.'
    ],
    examples: [
      'orca folder-workspace create --project-group current --name "Task 42"',
      'orca folder-workspace create --project-group "Client apps" --json'
    ]
  }
]
