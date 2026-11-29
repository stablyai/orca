import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

// Status is a flag because a subcommand would collide with searching for the word "status".
export const SEARCH_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['search'],
    summary: 'Search the full text of agent sessions indexed on the selected Orca host',
    usage:
      'kairo search <query> [--scope conversation|all] [--fresh] [--limit <n>] [--cursor <c>] [--agent <id>] [--path <p>] [--since <iso>] [--sort relevance|newest] [--debug] [--json]\n  orca search --index-status [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'query',
      'scope',
      'fresh',
      'limit',
      'cursor',
      'agent',
      'path',
      'since',
      'sort',
      'debug',
      'index-status'
    ],
    repeatableFlags: ['agent', 'path'],
    positionalArgs: ['query'],
    notes: [
      'Searches one host: this machine, or the paired Orca server named by --environment / --pairing-code. There is no all-computers search.',
      'In an Orca SSH terminal, the forwarded CLI searches the controlling Orca runtime by default. Use --environment / --pairing-code to select a paired server; --path only filters results on the selected runtime.',
      'Quote a multi-word query, or pass it as --query "<text>"; unquoted words are read as command names.',
      '--scope conversation and --scope all (the default) search user and assistant turns; tool output is excluded.',
      '--fresh waits up to five seconds for the host to reconcile its index before searching, then searches anyway.',
      '--agent and --path may be repeated. --path is a literal execution-host path and is not expanded or resolved against the current directory.',
      '--since takes an ISO 8601 timestamp with an offset, for example 2026-08-01T00:00:00Z.',
      '--limit is per page (default 20, maximum 100). Pass the printed cursor back with --cursor to read the next page.',
      'A cursor belongs to one query on one host. Change the query, the filters, or the host and the cursor stops being valid.',
      'Resume commands and source paths are printed only for a host on this machine; a paired server withholds them.',
      '--json prints the runtime response envelope with the search contract answer under `result`.'
    ],
    examples: [
      'kairo search "strict mode violation getByRole"',
      'kairo search resolveTerminalPath --agent claude --sort newest',
      'kairo search "kernel panic" --path /Users/me/orca --since 2026-08-01T00:00:00Z --json',
      'kairo search "kernel panic" --limit 50 --cursor eyJ2IjoxfQ',
      'kairo search --index-status',
      'kairo search "flaky test" --environment build-server'
    ]
  }
]
