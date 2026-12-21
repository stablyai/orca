import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CONTEXT_NOTES = [
  'Single-call orientation combining registered repos, active worktrees, supervised workers, and open bot items over parallel RPCs.',
  "Run from a bot's chat to scope items to that bot; pass --bot <name> from another terminal. --here requires running inside a bot chat (omit it outside a bot chat); --all includes closed items and released workers; --run narrows workers to one Run.",
  '--limit caps each section (1–100; with --include-remote, local and paired-server worker rows each get up to --limit on page 1). Pass --items-cursor or --workers-cursor to continue paginated sections; --workers-cursor pages only this server, so pass --environment <server> (or `orca orchestration worker-list --on <server>`) for additional paired-server rows.',
  '--include-remote adds paired-server worktrees and remote worker observations. Pass --environment <server> to inspect a paired Orca server directly.'
]

export const BOT_CONTEXT_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'context'],
  summary: 'Show registered repos, active worktrees and workers, and open bot items in one call',
  usage:
    'orca bot context [--bot <name>] [--run <run_id>] [--here] [--all] [--include-remote] [--limit <1-100>] [--items-cursor <c>] [--workers-cursor <c>] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'bot',
    'run',
    'here',
    'all',
    'include-remote',
    'limit',
    'items-cursor',
    'workers-cursor'
  ],
  booleanFlags: ['here', 'all', 'include-remote']
}
