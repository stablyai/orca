import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import { withBrowserPageTarget } from './browser-page-target'

export const BROWSER_TAB_PROFILE_COMMAND_SPECS: CommandSpec[] = withBrowserPageTarget([
  {
    path: ['browser', 'tab', 'profile', 'list'],
    retiredPaths: [['tab', 'profile', 'list']],
    summary: 'List browser session profiles available to browser tabs',
    usage: 'orca browser tab profile list [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['browser', 'tab', 'profile', 'create'],
    retiredPaths: [['tab', 'profile', 'create']],
    summary: 'Create a browser session profile for browser tabs',
    usage: 'orca browser tab profile create --label <name> [--scope <isolated|imported>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'label', 'scope']
  },
  {
    path: ['browser', 'tab', 'profile', 'rename'],
    summary: 'Rename a browser session profile without changing its cookies or ID',
    usage: 'orca browser tab profile rename --profile <id> --label <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'label']
  },
  {
    path: ['browser', 'tab', 'profile', 'delete'],
    retiredPaths: [['tab', 'profile', 'delete']],
    destructive: true,
    summary: 'Delete a browser session profile used by browser tabs',
    usage: 'orca browser tab profile delete --profile <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile']
  },
  {
    path: ['browser', 'tab', 'profile', 'set-default'],
    retiredPaths: [['tab', 'profile', 'set-default']],
    summary: 'Set the default browser profile for new tabs',
    usage: 'orca browser tab profile set-default --profile <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile']
  },
  {
    path: ['browser', 'tab', 'profile', 'set'],
    retiredPaths: [['tab', 'profile', 'set']],
    summary: 'Switch a browser tab to a different browser profile',
    usage:
      'orca browser tab profile set (--page <id> | --worktree <selector>) --profile <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'worktree']
  },
  {
    path: ['browser', 'tab', 'profile', 'show'],
    retiredPaths: [['tab', 'profile', 'show']],
    summary: 'Show the browser profile bound to a tab',
    usage: 'orca browser tab profile show --page <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'tab', 'profile', 'use-default'],
    retiredPaths: [['tab', 'profile', 'use-default']],
    summary: 'Switch a browser tab back to the default browser profile',
    usage: 'orca browser tab profile use-default --page <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'tab', 'profile', 'clone'],
    retiredPaths: [['tab', 'profile', 'clone']],
    summary: 'Clone a browser tab into a different browser profile',
    usage:
      'orca browser tab profile clone --profile <id> [--page <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'worktree']
  }
])
