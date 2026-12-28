import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const REVIEW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['review', 'run'],
    summary: "Review a workspace's changes with AI reviewers; findings become diff notes",
    usage:
      'orca review run [--reviewer claude,codex] [--range uncommitted|branch|snapshot] [--base <ref>] [--snapshot <oid>] [--origin <label>] [--supersede] [--skip-if-same-diff] [--worktree <selector>] [--no-wait] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'reviewer',
      'range',
      'base',
      'snapshot',
      'origin',
      'supersede',
      'skip-if-same-diff',
      'worktree',
      'no-wait'
    ],
    booleanFlags: ['supersede', 'skip-if-same-diff', 'no-wait'],
    notes: [
      'Reviewers run headless on the host that owns the workspace: claude (Claude Code), codex (Codex), coderabbit (CodeRabbit CLI), or custom:<id> from Settings. `orca review reviewers` lists what is installed there.',
      'Without --reviewer, every installed one of claude and codex runs.',
      '--range defaults to uncommitted (working tree and index against HEAD). --range branch compares the branch with --base, which it requires. --range snapshot reviews the commit or tree --snapshot <oid> (against its parent, or HEAD for a tree, unless --base) in a temporary checkout, never the live working tree.',
      '--supersede cancels a review already running in the workspace instead of failing; --skip-if-same-diff returns the latest run when it reviewed the same diff, with the same live files for uncommitted and branch ranges, the same reviewers, prompt and origin.',
      'Findings land as notes in the diff, tagged with the reviewer and severity; a re-run replaces that reviewer’s unsent findings. Send them to the agent from the diff or the notes list.',
      'The command waits until every reviewer finishes and prints a summary, exiting 1 unless every reviewer finished; --no-wait returns the run id at once.',
      '--origin labels who asked (letters, digits, and : . _ -, e.g. bot:review); it is kept on the run and on each finding.'
    ],
    examples: [
      'orca review run',
      'orca review run --reviewer claude --range branch --base origin/main',
      'orca review run --worktree branch:feature --no-wait --json'
    ]
  },
  {
    path: ['review', 'findings'],
    summary: "List a workspace's AI review findings (the tagged diff notes)",
    usage:
      'orca review findings [--run <run-id>] [--reviewer <id>] [--origin <label>] [--include-sent] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'reviewer', 'origin', 'include-sent', 'worktree'],
    booleanFlags: ['include-sent'],
    notes: [
      'Each finding is a diff note with a stable id, file, line range, body and its aiReview tag (reviewer, severity, title, run, origin).',
      'Findings already sent to an agent are left out unless --include-sent.'
    ],
    examples: ['orca review findings --json', 'orca review findings --origin bot:review']
  },
  {
    path: ['review', 'reviewers'],
    summary: 'List the AI reviewers available on the workspace’s host',
    usage: 'orca review reviewers [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    examples: ['orca review reviewers']
  },
  {
    path: ['review', 'status'],
    summary: 'Show the latest AI review run in a workspace',
    usage: 'orca review status [--run <run-id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'worktree'],
    notes: [
      'With --run, a run the host no longer knows (e.g. after a restart) reads as interrupted.'
    ],
    examples: ['orca review status']
  },
  {
    path: ['review', 'cancel'],
    summary: 'Cancel a running AI review',
    usage: 'orca review cancel [--run <run-id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'worktree'],
    notes: [
      'Without --run, cancels the workspace’s running review. Findings already written stay.'
    ],
    examples: ['orca review cancel']
  }
]
