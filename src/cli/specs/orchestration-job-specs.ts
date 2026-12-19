import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_JOB_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'job-start'],
    summary: 'Run a command in a terminal on a placed host (a build, test or check; no agent)',
    usage:
      'orca orchestration job-start (--on <server|local|any|key=value,...> --worktree <selector on that host> | --with <dispatch_id>) --command <text> [--weight <light|heavy>] [--repo <host repo>] [--queue-ms <n>] [--wait [--timeout <ms>]] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'on',
      'worktree',
      'command',
      'weight',
      'repo',
      'queue-ms',
      'wait',
      'timeout',
      'retry-request',
      'from',
      'with'
    ],
    booleanFlags: ['wait'],
    notes: [
      'Placement is the same as worker-start --on: live hosts only, that accept the --weight (heavy by default) and have room; no agent login is needed. A worktree lives on one host, so with a selector the job goes to the best matching host where --worktree resolves. On an on-demand pool where no connected member has the worktree, the member that takes the job (a free agent slot, else a pod the pool starts) first clones --repo into --worktree path:<dir> through the credential gateway; the repo must be linked on a member of the pool (host-repo-link), and job-show and Fleet say cloning meanwhile. Without --repo or a path: worktree such a job is refused at once. The command runs non-interactively (`sh -c`) in a new terminal there, and the terminal ends with its status.',
      "--with <dispatch> runs the job in that worker's worktree on its host (a test run next to its work), as a tester: its git is read-only (status, log, diff and the like run; commits, resets, checkouts, stashes, adds and pushes are refused) and its TMPDIR, cache and output directory (ORCA_ATTACHED_OUTPUT_DIR) are its own, removed when it ends. It counts against that host's room and budget. Files the command writes are not held back: use it for builds that honour per-run directories.",
      '--wait follows the job until it ends, prints its last output lines and exits with its status, however long the job runs; --timeout <ms> caps that wait (the job keeps running; the command exits 124). Without it, read it later with job-show; the full output stays in the terminal (`orca terminal read --environment <host> --terminal <handle>`).',
      'A retry with the same --retry-request returns the same job instead of starting another. Windows hosts are not supported yet. --queue-ms (up to 600000, 10 min) lets a job on a full host or pool wait that long for room; with --wait it waits 10 min by default (--queue-ms 0 refuses at once), without it it is refused at once. A coordinator restart ends the wait.',
      'On a host whose credential gateway is set, the job reaches github.com, gitlab.com and the npm registry only through the coordinator, with a fetch-only token of its own (revoked when it ends): git for --repo (linked with host-repo-link), npm for anyone. Other forges and registries, and tools that call a forge API directly (gh, glab), fail there.'
    ],
    examples: [
      'orca orchestration job-start --on pool=home --worktree path:/srv/src/app --command "pnpm test" --wait',
      'orca orchestration job-start --on local --weight light --worktree active --command "git status"'
    ]
  },
  {
    path: ['orchestration', 'job-show'],
    summary: 'Show a command job: its state, exit status and last output lines',
    usage: 'orca orchestration job-show --job <job_id> [--wait-ms <ms>] [--lines <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'job', 'wait-ms', 'lines'],
    notes: [
      'Prints the last 40 output lines by default; --lines reads up to 5000. A job ends on its own: the coordinator follows each running job and frees its host when it exits.'
    ],
    examples: ['orca orchestration job-show --job job_0123456789ab --wait-ms 30000']
  },
  {
    path: ['orchestration', 'job-list'],
    summary: 'List recent command jobs',
    usage: 'orca orchestration job-list [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit']
  }
]
