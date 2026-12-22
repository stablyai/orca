import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const WORKTREE_SET_COMMAND_SPEC: CommandSpec = {
  path: ['worktree', 'set'],
  summary: 'Update Orca metadata for a worktree',
  usage:
    'orca worktree set --worktree <selector> [--display-name <name>] [--issue <number|null>] [--pr <number|null>] [--linear-issue <identifier-or-url|null>] [--gitlab-issue <number-or-url|null>] [--gitlab-mr <number-or-url|null>] [--comment <text>] [--workspace-status <id>] [--unread|--read] [--base-ref <ref>|--no-base-ref] [--parent-worktree <selector> [--parent-environment <environment>]|--no-parent] [--json]',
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
    'base-ref',
    'no-base-ref',
    'parent-worktree',
    'parent-environment',
    'no-parent'
  ],
  booleanFlags: ['no-base-ref', 'no-parent', 'read'],
  notes: [
    'Workspace status ids match the board columns (defaults: todo, in-progress, in-review, completed); custom statuses use their configured id.',
    'Pass --comment "" (or --comment=) to clear the comment.',
    'Pass --display-name "" (or --display-name=) to return a worktree\'s name to automatic, following its branch.',
    'Pass --linear-issue null to clear the Linear issue link.',
    "--base-ref sets this worktree's own base ref, which Source Control compares it with; the repo default and other worktrees keep theirs. Rebasing from Source Control needs a remote branch such as origin/release-2.0; a local branch or a tag works for the comparison only. Pass a branch or tag: once the branch has a PR or MR, Source Control uses the review's base in place of a saved full commit id. A ref that doesn't resolve in the worktree's repository is refused and nothing in the command is saved. --no-base-ref returns the worktree to the repo default (orca repo set-base-ref).",
    "--parent-worktree is looked up in the worktree's own environment; add --parent-environment <local|environment-id> for a parent in another environment. No other environment is searched.",
    'Pass --pr null, --gitlab-issue null, or --gitlab-mr null to clear only the matching link.',
    'Each link flag updates its own field and leaves unrelated links unchanged. GitLab URLs must match the stored source project or remote; they cannot select a foreign project.',
    'On a folder workspace (folder:<id>, or a path:/name: selector that matches one), only --display-name, --comment, --workspace-status and --unread/--read apply. Parent, base ref and link flags are refused; link it with orca reference add. A folder workspace has no automatic name, so a blank --display-name is refused.'
  ],
  examples: [
    'orca worktree set --worktree active --linear-issue STA-335 --json',
    'orca worktree set --worktree active --linear-issue null --json',
    'orca worktree set --worktree active --comment "" --json',
    'orca worktree set --worktree active --workspace-status in-review --unread --json',
    'orca worktree set --worktree active --base-ref origin/release-2.0 --json',
    'orca worktree set --worktree active --no-base-ref --json'
  ]
}
