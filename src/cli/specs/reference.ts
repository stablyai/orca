import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const REFERENCE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['reference', 'list'],
    summary: 'List the reviews and issues attached to a workspace',
    rootHelp: { section: 'References', summary: "List a workspace's linked reviews and issues" },
    usage: 'orca reference list --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['reference', 'add'],
    summary: 'Attach reviews or issues to a workspace',
    rootHelp: { section: 'References', summary: 'Attach review or issue URLs to a workspace' },
    usage:
      'orca reference add <url-or-jira-key>... --worktree <selector> [--reference-site <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'url', 'reference-site'],
    positionalArgs: ['url'],
    variadicPositional: true,
    repeatableFlags: ['url'],
    notes: [
      'Bare keys resolve Jira issues on the selected execution-host Jira site; use --reference-site to choose one explicitly. Other providers require full URLs.',
      'Existing links are unchanged; all inputs are validated and Jira keys resolved before writing. Full URLs do not require Jira lookup.',
      'A self-hosted .../issues/N URL, or a PR URL under a subpath, is attributed to Gitea when the execution host knows that server (Settings, or ORCA_GITEA_API_BASE_URL). Removal needs no connection.'
    ],
    examples: [
      'orca reference add https://github.com/acme/api/pull/5123 https://linear.app/acme/issue/STA-1234 --worktree name:api',
      'orca reference add ENG-123 --reference-site <id> --worktree name:api'
    ]
  },
  {
    path: ['reference', 'remove'],
    aliases: [['reference', 'rm']],
    summary: 'Detach reviews or issues from a workspace',
    rootHelp: { section: 'References', summary: 'Detach review or issue URLs from a workspace' },
    usage: 'orca reference remove [<url>...] [--key <key>...] --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'url', 'key'],
    positionalArgs: ['url'],
    variadicPositional: true,
    repeatableFlags: ['url', 'key'],
    notes: [
      'Use full URLs, or opaque --key values from reference list for older links without URLs.',
      'Removing an absent link succeeds without changing the workspace.'
    ]
  },
  {
    path: ['reference', 'find'],
    summary: 'Find workspaces and agents associated with a review or issue',
    rootHelp: { section: 'References', summary: 'Find workspaces and agents by URL or issue key' },
    usage:
      'orca reference find <url-or-issue-key> [--worktree <selector>|--repo <selector>] [--include-archived] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query', 'worktree', 'repo', 'include-archived', 'limit'],
    positionalArgs: ['query'],
    notes: [
      'Reads stored references only. Use orca search to search agent conversations.',
      'Issue keys search every matching source. Bare numbers and custom shorthand are unsupported.',
      'Returns up to 50 workspaces by default; truncated is true when more match.',
      'linked means recorded evidence associates that agent with the reference; workspace membership alone does not establish ownership.'
    ],
    examples: ['orca reference find STA-1234 --json']
  }
]
