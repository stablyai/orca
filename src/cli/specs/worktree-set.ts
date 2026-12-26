import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const WORKTREE_SET_COMMAND_SPEC: CommandSpec = {
  path: ['worktree', 'set'],
  summary: 'Update Orca metadata for a worktree',
  rootHelp: { section: 'Worktrees' },
  usage:
    'orca worktree set --worktree <selector> [--display-name <name>] [--issue <number|null>] [--pr <number|null>] [--linear-issue <identifier-or-url|null>] [--gitlab-issue <number-or-url|null>] [--gitlab-mr <number-or-url|null>] [--comment <text>] [--workspace-status <id>] [--unread|--read] [--mute-notifications|--unmute-notifications] [--parent-worktree <selector> [--parent-environment <environment>]|--no-parent] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'worktree',
    'display-name',
    'issue',
    'pr',
    'linear-issue',
    'gitlab-issue',
    'gitlab-mr',
    'comment',
    'workspace-status',
    'unread',
    'read',
    'mute-notifications',
    'unmute-notifications',
    'parent-worktree',
    'parent-environment',
    'no-parent'
  ],
  booleanFlags: ['no-parent', 'read', 'mute-notifications', 'unmute-notifications'],
  notes: [
    'Workspace status ids match the board columns (defaults: todo, in-progress, in-review, completed); custom statuses use their configured id.',
    'Pass --comment "" (or --comment=) to clear the comment.',
    'Pass --display-name "" (or --display-name=) to return a worktree\'s name to automatic, following its branch.',
    'Pass --linear-issue null to clear the Linear issue link.',
    "--parent-worktree is looked up in the worktree's own environment; add --parent-environment <local|environment-id> for a parent in another environment. No other environment is searched.",
    'Pass --pr null, --gitlab-issue null, or --gitlab-mr null to clear only the matching link.',
    'Each link flag updates its own field and leaves unrelated links unchanged. GitLab URLs must match the stored source project or remote; they cannot select a foreign project.',
    "--mute-notifications silences the workspace's banners, sounds, phone pushes and tray dot on the Orca this command runs against, like Mute Notifications in its menu; its unread dot still updates. --unmute-notifications turns them back on. With other changes it applies after they are saved; if it then fails (for example on an Orca too old for it), the saved result still prints and the command exits 1. A desktop that reaches this host as a paired server keeps its own mute list, so it still notifies until the workspace is muted from its menu there.",
    'On a folder workspace (folder:<id>, or a path:/name: selector that matches one), only --display-name, --comment, --workspace-status, --unread/--read and --mute-notifications/--unmute-notifications apply. Parent and link flags are refused; link it with orca reference add. A folder workspace has no automatic name, so a blank --display-name is refused.'
  ],
  examples: [
    'orca worktree set --worktree active --linear-issue STA-335 --json',
    'orca worktree set --worktree active --linear-issue null --json',
    'orca worktree set --worktree active --comment "" --json',
    'orca worktree set --worktree active --workspace-status in-review --unread --json',
    'orca worktree set --worktree active --mute-notifications --json'
  ]
}
