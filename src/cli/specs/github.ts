import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const GITHUB_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['github', 'prefetch'],
    summary: 'Prefetch GitHub issues into the local task cache for fast search',
    rootHelp: { section: 'GitHub', summary: 'Prefetch GitHub issues into the local task cache' },
    usage:
      'orca github prefetch (--repo <owner/repo|selector>... | --all) [--state open|closed|all] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'all', 'state', 'limit'],
    repeatableFlags: ['repo'],
    notes: [
      'Pass --repo one or more times with owner/repo, host/owner/repo, or a registered repo selector (id:<id>, name:<name>, path:<path>), or pass --all to warm every GitHub repo registered on this Orca host.',
      'Prefetched issues persist on disk partitioned by account scope, host, repository, and state so Cmd+J and Tasks fuzzy search return warm hits immediately.',
      'Partial failures are reported per repository without overwriting cached issues for other repositories.'
    ],
    examples: [
      'orca github prefetch --repo stablyai/orca',
      'orca github prefetch --repo stablyai/orca --state all --json',
      'orca github prefetch --all --state open --json'
    ]
  }
]
