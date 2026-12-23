import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TASKS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['tasks', 'sources'],
    summary: 'List built-in and plugin task sources available to this host',
    usage: 'orca tasks sources [--repo <id|name|path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo'],
    notes: [
      'Shows which repositories match each source via git remote routing.',
      'Plugin task sources support CLI reads when their worker handles `tasks.list` via `orca.panels.handle("tasks.list", ...)`.'
    ],
    examples: ['orca tasks sources', 'orca tasks sources --repo my-repo --json']
  },
  {
    path: ['tasks', 'list'],
    summary: 'List unified tasks across built-in and plugin task sources',
    usage:
      'orca tasks list [--source <id>] [--repo <id|name|path>] [--query <text>] [--state open|closed|all] [--limit <n>] [--all-sources] [--timeout-ms <ms>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'source',
      'repo',
      'query',
      'state',
      'limit',
      'all-sources',
      'timeout-ms'
    ],
    booleanFlags: ['all-sources'],
    notes: [
      'When run inside an Orca-managed repository or worktree without --repo or --all-sources, automatically scopes to that repository and routes via git remote.',
      'Returns normalized tasks from GitHub, GitLab, Linear, Jira, and enabled plugin task sources that handle `tasks.list`.'
    ],
    examples: [
      'orca tasks list',
      'orca tasks list --all-sources --json',
      'orca tasks list --source github --repo my-repo --limit 20',
      'orca tasks list --source plugin:acme.tapd/tapd --query login --json'
    ]
  }
]
