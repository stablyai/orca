import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const FOLD_READ_NOTE =
  'JSON includes collapsed for confirmed projects on a desktop with its built-in runtime. With multiple windows, pass --window <key> from orca window list.'

function foldCommand(verb: 'collapse' | 'expand', summary: string): CommandSpec {
  return {
    path: ['repo', verb],
    summary,
    rootHelp: { section: 'Repos' },
    usage: `orca repo ${verb} --repo <selector> [--host <host>] [--window <key>] [--json]`,
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'repo', 'host', 'window'],
    notes: [
      'Keeps the heading and changes only this project section. Repos sharing a heading fold together. Repeating the command keeps the requested state.',
      'Use a local desktop window grouped by Project with the built-in runtime. With multiple windows, pass the exact key from orca window list. Use --host to select a local or SSH registration.',
      'Check collapsed with repo list --json or repo show --json in the same window.'
    ],
    examples: [`orca repo ${verb} --repo id:<repoId> --window main --json`]
  }
}

export const REPO_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['repo', 'list'],
    summary: 'List repos registered in Orca',
    rootHelp: { section: 'Repos' },
    usage: 'orca repo list [--window <key>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'window'],
    notes: [FOLD_READ_NOTE]
  },
  {
    path: ['repo', 'add'],
    summary: 'Add a project to Orca by filesystem path',
    rootHelp: { section: 'Repos' },
    usage: 'orca repo add --path <path> [--kind git|folder] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'path', 'kind'],
    notes: [
      'Defaults to git. Use --kind folder for an ordinary directory, including a parent of separate Git repositories; worktrees attached to a folder workspace appear in its Source Control panel, one section each.',
      'With --environment, --path must be an absolute path on that Orca server.'
    ],
    examples: ['orca repo add --path /abs/path/to/folder --kind folder --json']
  },
  {
    path: ['repo', 'show'],
    summary: 'Show one registered repo',
    rootHelp: { section: 'Repos' },
    usage: 'orca repo show --repo <selector> [--host <host>] [--window <key>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'host', 'window'],
    notes: [FOLD_READ_NOTE]
  },
  foldCommand('collapse', 'Collapse a project in the sidebar and keep its heading'),
  foldCommand('expand', 'Expand a project in the sidebar'),
  {
    path: ['repo', 'set'],
    summary:
      "Clear a repo's GitHub project link, or set its non-Orca worktree visibility or browser profile",
    rootHelp: {
      section: 'Repos',
      summary: "Clear a repo's GitHub link, or set worktree visibility or browser profile"
    },
    usage:
      'orca repo set --repo <selector> [--upstream none] [--external-worktree-visibility show|hide|inherit] [--browser-profile <id>|inherit] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'repo',
      'upstream',
      'external-worktree-visibility',
      'browser-profile'
    ],
    notes: [
      '--upstream none clears the GitHub project link, so a folder filed under the wrong project goes back to its own remote or folder. Its workspaces stay.',
      'show and hide override the global non-Orca worktree visibility default for this repo; inherit clears the override.',
      'Per-worktree visibility rules still apply.',
      "--browser-profile picks the profile new browser tabs in this repo use, overriding the Browser setting's profile for new tabs; inherit clears it. Ids come from `orca browser tab profile list`; `default` is the Default profile."
    ],
    examples: [
      'orca repo set --repo path:/path/to/repo --external-worktree-visibility show --json',
      'orca repo set --repo name:acme-web --browser-profile <profileId> --json',
      'orca repo set --repo id:<repoId> --upstream none --json'
    ]
  },
  {
    path: ['repo', 'hide'],
    summary: "Hide a project from Orca's sidebar",
    rootHelp: { section: 'Repos' },
    usage: 'orca repo hide --repo <selector> [--host <host>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'host'],
    notes: [
      'Only the view changes: open terminals, agents, automations and scripts keep running, and repo list still lists the repo with hiddenAt set.',
      "Hiding applies to one host's copy; with --host, it picks which copy of a repo set up on several hosts.",
      'On a paired Orca server the flag lives on that server, so it hides the project for everyone connected to it.'
    ],
    examples: ['orca repo hide --repo name:orca --json']
  },
  {
    path: ['repo', 'unhide'],
    summary: "Show a hidden project in Orca's sidebar again",
    rootHelp: { section: 'Repos' },
    usage: 'orca repo unhide --repo <selector> [--host <host>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'host'],
    notes: ["Shows one host's copy again; on a paired Orca server, for everyone connected to it."]
  },
  {
    path: ['repo', 'set-base-ref'],
    summary: "Set the repo's default base ref for future worktrees",
    rootHelp: { section: 'Repos' },
    usage: 'orca repo set-base-ref --repo <selector> --ref <ref> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'ref']
  },
  {
    path: ['repo', 'search-refs'],
    summary: 'Search branch/tag refs within a repo',
    rootHelp: { section: 'Repos' },
    usage: 'orca repo search-refs --repo <selector> --query <text> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'query', 'limit']
  }
]
