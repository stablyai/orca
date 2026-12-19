import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_TRANSFER_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'share'],
    summary: "Share a worker's commits with another worker or host, through the coordinator",
    usage:
      'orca orchestration share --dispatch <id> [--to dispatch:<id> | --to host:<name|local>] [--include-uncommitted] [--review] [--max-bytes <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'dispatch',
      'to',
      'include-uncommitted',
      'review',
      'max-bytes',
      'from'
    ],
    booleanFlags: ['include-uncommitted', 'review'],
    notes: [
      "The worker's commits since its base (or since its last share to the same target) travel as a git bundle over the coordinator's own connections to both hosts: no shared remote and no git credentials are needed on either.",
      "They land on refs/orca/shared/<dispatch>/<n> in the target worker's repository, and that worker gets a mail saying how to look at and take them (cherry-pick or merge). A host target keeps them in its own transfer store and checks them out in a detached review worktree.",
      "--include-uncommitted adds a snapshot commit of the uncommitted and untracked work (made in a private index; the worker's branch, index and files are untouched; secrets and very large files stay behind).",
      "Without --to, an attached reviewer's or tester's work goes back to the worker it is attached to (use --include-uncommitted for edits it did not commit).",
      'Only between workers of one Run (or by a person); the target host must be at trust restricted or owner. Size cap 200 MB by default (--max-bytes). Every transfer is logged in Fleet events. Run it where the Run is coordinated.'
    ],
    examples: [
      'orca orchestration share --dispatch ctx_abc123 --to dispatch:ctx_def456',
      'orca orchestration share --dispatch ctx_rev789 --include-uncommitted'
    ]
  },
  {
    path: ['orchestration', 'send-files'],
    summary:
      "Send files from a worker's worktree to another worker's inbox, through the coordinator",
    usage:
      'orca orchestration send-files --to <dispatch:<id>|host:<name>> [--dispatch <id>] <path>... [--max-bytes <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'to', 'dispatch', 'path', 'max-bytes', 'from'],
    repeatableFlags: ['path'],
    positionalArgs: ['path'],
    variadicPositional: true,
    notes: [
      "Paths are relative to the sending worker's worktree (--dispatch, or the calling worker). A path outside it, through .. or a symlink, refuses the send; symlinks inside a named directory and .git are skipped.",
      "The files travel as a sha256-checked tar.zst and land in the target worktree's .orca/inbox/<dispatch>/<n>/ (kept out of git); the target worker gets a mail listing them. For logs, screenshots and build artifacts.",
      'Same limits as share: one Run, target host at least restricted, 200 MB by default (--max-bytes), logged in Fleet events.'
    ],
    examples: [
      'orca orchestration send-files --to dispatch:ctx_def456 test-output.log screenshots/'
    ]
  },
  {
    path: ['orchestration', 'transfers'],
    summary: 'List the commits and files shared from or to a worker',
    usage: 'orca orchestration transfers --dispatch <id> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'limit']
  }
]
