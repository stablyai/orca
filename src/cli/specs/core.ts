import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import { WORKTREE_LISTING_SCOPE_NOTES } from './worktree-listing-scope-notes'
import { WORKTREE_CREATE_COMMAND_SPEC } from './worktree-create'
import { WORKTREE_SET_COMMAND_SPEC } from './worktree-set'
import { SERVE_COMMAND_SPECS } from './serve'
import { REPO_COMMAND_SPECS } from './repo'
import { TERMINAL_SEND_COMMAND_SPEC } from './terminal-send'
import { TERMINAL_CLOSE_COMMAND_SPEC } from './terminal-close'
import { TERMINAL_SET_PANE_TITLE_COMMAND_SPEC } from './terminal-set-pane-title'

export const CORE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['open'],
    summary: 'Launch Orca, or open a project, workspace, or bot in a new window',
    rootHelp: {
      section: 'Startup',
      summary: 'Launch Orca and wait for the runtime to be reachable'
    },
    usage: 'orca open [--new-window [<project|workspace> | --bot <bot>]] [--host <host>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'new-window', 'target', 'project', 'worktree', 'bot', 'host'],
    positionalArgs: ['target'],
    notes: [
      'Without --new-window, starts Orca without taking the foreground and does nothing when an Orca window is already open. Agents should run it only when the user asks or `orca status --json` reports Orca is not running or still cannot connect after about 30 seconds of retries, never to retry a failed command.',
      'With --new-window <project|workspace> or --new-window --bot <bot>, opens that project, workspace, or bot in its own desktop window (starting Orca first if needed). Pass --project, --worktree, or --bot to disambiguate, and --host when the same target exists on multiple hosts.'
    ],
    examples: [
      'orca open',
      'orca open --json',
      'orca open --new-window acme-api',
      'orca open --new-window branch:fix-login',
      'orca open --new-window --bot layout-owner'
    ]
  },
  ...SERVE_COMMAND_SPECS,
  {
    path: ['status'],
    summary: 'Show app/runtime/graph readiness',
    rootHelp: { section: 'Startup' },
    usage: 'orca status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      "caller.orcaSessionId is this agent's Orca session ID, as Orca resolved it, when the agent runs as an Orca session; otherwise caller is omitted."
    ],
    examples: ['orca status', 'orca status --json']
  },
  {
    path: ['claude-teams'],
    argumentMode: 'passthrough',
    summary: 'Start Claude Code Agent Teams in the current Orca terminal',
    rootHelp: { section: 'Agents', order: 1 },
    usage: 'orca claude-teams [claude args...]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Passes all following arguments through to Claude Code after enabling Agent Teams native panes.',
      'Must be run from inside an Orca terminal. Starts Claude Code Agent Teams in the current pane and opens teammates as native Orca splits.'
    ],
    examples: ['orca claude-teams', 'orca claude-teams --resume <session-id>']
  },
  ...REPO_COMMAND_SPECS,
  {
    path: ['worktree', 'list'],
    summary: 'List Orca-managed worktrees',
    rootHelp: { section: 'Worktrees' },
    usage: 'orca worktree list [--repo <selector>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'limit'],
    notes: [...WORKTREE_LISTING_SCOPE_NOTES]
  },
  {
    path: ['worktree', 'show'],
    summary: 'Show one worktree',
    rootHelp: { section: 'Worktrees' },
    usage: 'orca worktree show --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['worktree', 'activate'],
    summary: 'Ask Orca to open a worktree, waking a sleeping recipe VM behind it',
    rootHelp: {
      section: 'Worktrees',
      summary: 'Ask Orca to open a worktree, waking a sleeping recipe VM'
    },
    usage: 'orca worktree activate --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: [
      'With --environment naming a recipe VM that is asleep, Orca on this computer wakes the VM first and waits for it.',
      "With --environment, Orca asks this machine's desktop app first, then that server's window if the worktree was not shown here.",
      'Folder workspaces cannot be activated from the CLI yet; open them from the Orca sidebar.'
    ],
    examples: ['orca worktree activate --worktree branch:fix-login --environment sandbox']
  },
  {
    path: ['worktree', 'move'],
    summary: 'Move a workspace to another computer, uncommitted work, chats and terminals included',
    rootHelp: {
      section: 'Worktrees',
      summary: 'Move a workspace to another computer with its work and chats'
    },
    usage:
      'orca worktree move --worktree <selector> --to <host> [--from <host>] [--repo <selector>] [--force] [--dry-run] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'to', 'from', 'repo', 'force', 'dry-run'],
    notes: [
      'Needs the worker fleet on. --to and --from name a paired computer (or here); --from defaults to this computer.',
      'A git workspace carries its branch, commits and staged, unstaged and untracked files (not ignored ones, nor secret-looking ones like .env); the target rebuilds it in a new worktree of the same project, cloning the project from its origin remote when the target has none. A folder workspace copies its files into the same-named project group there.',
      'Its Claude and Codex chats move with it and resume there; its other terminals close and open fresh there. The workspace is removed from where it was once the target opened it and every chat followed; until then it stays.',
      'Before anything moves the target is checked: reachable, the project present or clonable, room for the chats by fleet limits. A refusal says why. --dry-run stops after the check.',
      '--force moves chats that are in a turn: the turn is cut and the agent resumes from where it stopped.'
    ],
    examples: [
      'orca worktree move --worktree branch:fix-login --to build-box-1',
      'orca worktree move --worktree path:/work/acme-web --to ci-pool --dry-run'
    ]
  },
  {
    path: ['worktree', 'current'],
    summary: 'Show the Orca-managed worktree for the current directory',
    rootHelp: { section: 'Worktrees' },
    usage: 'orca worktree current [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Resolves the current shell directory to a path: selector so agents can target the enclosing Orca worktree without spelling out $PWD.'
    ],
    examples: ['orca worktree current', 'orca worktree current --json']
  },
  WORKTREE_CREATE_COMMAND_SPEC,
  WORKTREE_SET_COMMAND_SPEC,
  {
    path: ['worktree', 'rm'],
    aliases: [
      ['worktree', 'remove'],
      ['worktree', 'delete']
    ],
    destructive: true,
    summary: 'Remove a Git worktree or a folder workspace entry from Orca',
    rootHelp: { section: 'Worktrees', summary: 'Remove a worktree from Orca and git' },
    usage:
      'orca worktree rm --worktree <selector> [--force] [--delete-branch] [--run-hooks] [--allow-failed-archive-hook] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'worktree',
      'force',
      'delete-branch',
      'run-hooks',
      'allow-failed-archive-hook'
    ],
    notes: [
      'Needs an explicit workspace: --worktree current and active are refused, and the error names the selector they resolve to right now, as `git worktree remove` needs a path. For a non-root folder workspace, removes its Orca entry and stops its sessions without deleting the folder or touching Git. But if the entry has its own Git checkouts (taskFolderMembers in orca worktree list --json), it deletes them; without --force it refuses over uncommitted changes there, but not over ignored files. The folder project root cannot be removed with this command. For a group folder workspace (folder:<id>, or a path:/name: selector that matches one), Orca forgets it and the folder stays on disk; --delete-branch is refused; --run-hooks runs its group Archive script on supported hosts.',
      'Use --worktree "id:<full-instance-id>" with the full id from orca worktree list --json to select one folder workspace; several entries can share the same path.',
      "For a Git worktree, once any archive hook and the Git checks pass, removal stops its terminals and agent sessions even without --force; without --force it then refuses if Orca cannot prove they exited, possibly after some have already stopped. A folder workspace's sessions are stopped best-effort with no exit check.",
      'Works from a terminal or agent session inside the workspace it removes: after every check passes, Orca answers with removing: true and stopsCaller: true, then stops that workspace, the caller included, and removes it. A failure after that answer keeps the workspace and reaches only the Orca log. An Orca too old to answer first refuses instead.',
      'Repo-defined orca.yaml archive hooks are skipped unless --run-hooks is passed.',
      'With --run-hooks, a failed archive hook blocks the removal: nothing is stopped, deleted or deregistered, and the command exits non-zero with error code worktree_archive_hook_failed. --force does not waive this.',
      'Pass --allow-failed-archive-hook to delete anyway after the hook has run and failed; the waived failure is reported back on result.archiveHookOverride. It requires --run-hooks. Even with a waiver, a timeout blocks removal on WSL or if Orca cannot confirm the script stopped. Orca cannot track a process that moves into its own process group or session and redirects its output.',
      'On newer hosts with branch-choice support, Git worktree removal keeps the local branch, including with --force. Pass --delete-branch to attempt safe branch deletion, including branches that predated the worktree. Orca proves a branch is merged into its base ref (recorded base, origin/HEAD, or HEAD) before deleting it; branches that are only pushed to their own upstream or whose changes cannot be proved merged are retained. Up-to-date hosts keep main, master, the branches named by the main checkout’s HEAD and init.defaultBranch, and branches named by resolved refs/remotes/<remote>/HEAD. Orca also checks dangling HEADs for origin and configured remotes. In result.preservedBranch, reason is "protected" for a protected branch and "unverified" if Git could not verify the default. Both keep the branch. Older hosts may delete these branches after a merge. In --json output, newer hosts report result.branchDeleted and result.branchDeleteOutcome (deleted, skipped, preserved, checked-out, not-found, or detached). Older hosts keep their existing branch policy, print a warning, and omit branchDeleted; a removal result without branchDeleted does not confirm branch deletion.'
    ]
  },
  {
    path: ['worktree', 'ps'],
    summary: 'Show a compact orchestration summary across worktrees',
    rootHelp: { section: 'Worktrees' },
    usage: 'orca worktree ps [--since <age>] [--limit <n>] [--agent-wait] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'since', 'limit', 'agent-wait'],
    notes: [
      ...WORKTREE_LISTING_SCOPE_NOTES,
      'Each workspace shows its project, the bot it is under (if any), its PR and issue, and each open agent with what it was last asked and last said. An idle agent is open at its prompt; `--terminal` messages it. "open, no handle yet" is a live agent with no handle; `orca terminal list --worktree <id>` gives its terminal one. --since 7d (or 30m, 12h, 2w) lists only workspaces active in that time, most recent first.',
      'An idle turn can have failed, been interrupted or ended without confirmation. A lead can fail while its children keep working. An unmarked row may have an unknown outcome.',
      'JSON omits agentWait by default; pass --agent-wait to add the `terminal show` wait verdict to each terminal-backed agent row on the returned page.'
    ]
  },
  {
    path: ['terminal', 'list'],
    summary: 'List live Orca-managed terminals',
    rootHelp: { section: 'Terminals' },
    usage:
      'orca terminal list [--worktree <selector>] [--limit <n>] [--include-visual-layouts] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'limit', 'include-visual-layouts'],
    notes: [
      'JSON omits visualLayouts by default; pass --include-visual-layouts when machine-readable tab and pane topology is required.'
    ]
  },
  {
    path: ['terminal', 'show'],
    summary: 'Show terminal metadata and preview',
    rootHelp: { section: 'Terminals' },
    usage: 'orca terminal show [--terminal <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal']
  },
  {
    path: ['terminal', 'read'],
    summary: 'Read bounded terminal output',
    rootHelp: { section: 'Terminals' },
    usage:
      'orca terminal read [--terminal <handle>] [--cursor <n>] [--limit <n>] [--screen] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'cursor', 'limit', 'screen'],
    notes: [
      'Omit --terminal to target the active terminal in the current worktree.',
      'By default this returns accumulated terminal output with escape sequences stripped, not the rendered screen. Any program that repaints a line — shells, progress bars, TUIs — comes back as stacked fragments, so one `clear` keystroke by keystroke reads as `cclclecleaclear`, and spaces a prompt draws by moving the cursor are absent.',
      'Use --screen to read what the terminal actually renders. Prefer it whenever the answer depends on how output looks rather than what was emitted over time; the default is unsuitable for verifying rendered output.',
      'The result reports source: stream when it is accumulated output, screen when it is the rendered screen, and screen-unavailable when a screen was asked for but none could be rendered and the accumulated output is being returned instead. An absent source means the host predates the field.',
      'When present, draft is UI-only composer text excluded from tail; never treat it as terminal output or a submitted instruction.',
      '--screen and --cursor are mutually exclusive: a screen read is the current frame and has no history to page.',
      'With --json, fields are under result.terminal: handle, status (running | exited | unknown), tail (output lines), tailRows (row-wrap metadata aligned with tail), truncated, limited, oldestCursor, nextCursor, latestCursor, returnedLineCount (lines in tail), source, draft. Fields other than handle, status, tail, truncated, and nextCursor may be absent.',
      'truncated means requested or older output is no longer retained; limited means the line limit (--limit, default 120 for tail previews) or the size budget cut this response short.',
      'Use --cursor with the nextCursor value from a previous read to get only new output since that read. nextCursor is null when the terminal has no line cursors to page.',
      'latestCursor is the end of retained output, not a paging token: after a cursor read, keep paging with nextCursor while limited is true and nextCursor differs from latestCursor.',
      'Use --limit to request more retained lines for long agent responses; when a tail preview is limited and line cursors are available, page retained output from its start with --cursor <oldestCursor> --limit <n>.',
      'Useful for capturing the response to a command: read before sending, then read --cursor <prev> after waiting.'
    ],
    examples: [
      'orca terminal read --json',
      'orca terminal read --terminal term_abc123 --cursor 42 --limit 1000 --json',
      'orca terminal read --terminal term_abc123 --screen --json'
    ]
  },
  TERMINAL_SEND_COMMAND_SPEC,
  {
    path: ['terminal', 'wait'],
    summary: 'Wait for a terminal condition',
    rootHelp: { section: 'Terminals', summary: 'Wait for a terminal condition (exit, tui-idle)' },
    usage:
      'orca terminal wait [--terminal <handle>] --for exit|tui-idle [--timeout-ms <ms>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'for', 'timeout-ms'],
    notes: [
      'exit waits until the process of the terminal itself ends. A command typed into a shell can finish while the shell stays open, so read the terminal to see that. tui-idle waits until an agent CLI such as Claude Code or Codex stops working and shows its prompt.',
      'Always pass --timeout-ms. A timeout means the condition has not been met yet, not that the terminal failed.'
    ],
    examples: [
      'orca terminal wait --terminal term_abc123 --for exit --timeout-ms 60000 --json',
      'orca terminal wait --terminal term_abc123 --for tui-idle --timeout-ms 300000 --json'
    ]
  },
  {
    path: ['terminal', 'create'],
    summary: 'Create a terminal session in the current worktree',
    rootHelp: { section: 'Terminals', summary: 'Create a terminal session in a worktree' },
    usage:
      'orca terminal create [--worktree <selector>] [--title <name>] [--command <text>] [--shell <shell>] [--focus] [--keep-open] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'command', 'shell', 'title', 'focus', 'keep-open'],
    notes: [
      'Creates a visible terminal tab without switching focus when possible; falls back to a background handle if the UI cannot adopt it. Pass --focus to switch to it.',
      'With --json, pass result.terminal.handle to --terminal on the same host.',
      'This creates a terminal and runs --command in it. To start an agent, use `orca agent launch` (or `orca worktree create --agent` for a new checkout), which follows your Chat | CLI choice.',
      'Run from an orchestration worker, the terminal closes when that worker closes; pass --keep-open to keep it.',
      '--shell picks the shell the terminal IS on a Windows host (cmd.exe, powershell.exe, pwsh.exe, wsl.exe, bash.exe, git-bash); --command is typed into whatever shell the host started, so `--command cmd.exe` leaves a cmd running INSIDE the default shell and exiting it drops back to that shell.',
      'A host that cannot apply --shell refuses the create rather than quietly spawning its default shell: macOS and Linux execution hosts spawn the login shell, terminals routed over SSH resolve their shell on the SSH host, a --shell that contradicts the project execution runtime (WSL vs Windows host) is refused, and an Orca host older than --shell is refused by the CLI.'
    ],
    examples: [
      'orca terminal create --json',
      'orca terminal create --worktree active --command "pnpm dev" --json',
      'orca terminal create --worktree path:/projects/myapp --title "RUNNER" --command "npm test"',
      'orca terminal create --worktree path:/projects/myapp --command "pnpm dev" --focus',
      'orca terminal create --worktree path:C:/src/app --shell cmd.exe --json'
    ]
  },
  {
    path: ['terminal', 'switch'],
    // Preserve the legacy focus verb.
    aliases: [['terminal', 'focus']],
    summary: 'Ask Orca to show a terminal tab',
    rootHelp: { section: 'Terminals', order: 1 },
    usage: 'orca terminal switch [--terminal <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal'],
    notes: [
      'It asks an Orca window to show the terminal; agents should run it only when the user asked to switch.',
      "With --environment, Orca asks this machine's desktop app first, then that server's window if the terminal was not shown here.",
      'This is a request. With --json, result.focus.navigated: false means no window confirmed it, so do not tell the user their screen changed.'
    ],
    examples: ['orca terminal switch --terminal term_abc123']
  },
  TERMINAL_CLOSE_COMMAND_SPEC,
  {
    path: ['terminal', 'rename'],
    summary: 'Set or clear the title of a terminal tab',
    rootHelp: { section: 'Terminals' },
    usage: 'orca terminal rename [--terminal <handle>] [--title <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'title'],
    notes: [
      'Omit --title or pass an empty string to reset to the auto-generated title.',
      'A chat tab has no terminal handle; rename it with `orca chat rename`.'
    ],
    examples: [
      'orca terminal rename --terminal term_abc123 --title "RUNNER"',
      'orca terminal rename --terminal term_abc123 --json'
    ]
  },
  TERMINAL_SET_PANE_TITLE_COMMAND_SPEC,
  {
    path: ['terminal', 'split'],
    summary: 'Split an existing terminal pane',
    rootHelp: { section: 'Terminals' },
    usage:
      'orca terminal split [--terminal <handle>] [--direction horizontal|vertical] [--command <text>] [--retry-split <leafId>] [--keep-open] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'direction', 'command', 'retry-split', 'keep-open'],
    notes: [
      '--direction vertical puts the panes side by side; --direction horizontal stacks them.',
      'Run from an orchestration worker, the new pane closes when that worker closes; pass --keep-open to keep it.',
      'A timeout does not mean the split failed: the pane may still open and run --command. Re-run the same command with --retry-split <leafId> from the error to wait for that pane instead of splitting again.'
    ],
    examples: [
      'orca terminal split --terminal term_abc123 --direction horizontal --json',
      'orca terminal split --terminal term_abc123 --command "codex"'
    ]
  }
]
