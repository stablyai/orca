import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_WORKER_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'worker-start'],
    summary: 'Start one supervised worker on the Run home or a connected Orca server',
    rootHelp: {
      section: 'Orchestration',
      summary: 'Start a supervised worker locally or on a connected Orca server'
    },
    usage:
      'orca orchestration worker-start (--task <task_id> | --spec <text> | --spec-file <path|->) [--keep-open] [--on <server|local|any|key=value,...>] [--with <dispatch_id> [--role <peer|tester|reviewer>] [--keep]] [--spread <here|vms|k8s|all|selector> [--count <n> | --tasks-file <path|->] [--explain]] [--weight <light|heavy>] [--profile <light|agent|heavy|typecheck>] [--ram <size>] [--disk <size>] [--cpu <n>] [--needs computer-use] [--queue-ms <n>] [--worktree <current|selector|new-child|new-top-level>] (--agent <agent> | --terminal <handle>) [--task-title <text>] [--deps <json_array>] [--parent <task_id>] [--account <id|selected|spread>] [--model <id>] [--effort <level>] [--name <name>] [--repo <selector>] [--base-branch <ref>] [--display-name <text>] [--comment <text>] [--setup <run|skip|inherit>] [--retry-of <dispatch_id>] [--timeout-ms <n>] [--run <run_id>] [--from <handle>] [--retry-request <id>] [--item <n>] [--for <message_id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'task',
      'spec',
      'spec-file',
      'keep-open',
      'task-title',
      'deps',
      'parent',
      'on',
      'weight',
      'profile',
      'ram',
      'disk',
      'cpu',
      'needs',
      'queue-ms',
      'worktree',
      'name',
      'repo',
      'base-branch',
      'display-name',
      'comment',
      'setup',
      'agent',
      'model',
      'effort',
      'terminal',
      'retry-of',
      'account',
      'timeout-ms',
      'run',
      'from',
      'retry-request',
      'item',
      'for',
      'spread',
      'count',
      'tasks-file',
      'explain',
      'with',
      'role',
      'keep'
    ],
    booleanFlags: ['explain', 'keep'],
    identityFlagRoles: { from: 'caller', terminal: 'target' },
    notes: [
      "--item <n> (from a bot's own chat) links the worker to that item and moves your own item to In progress, unless it still asks your owner a question (it stays Needs you); another bot's item keeps its status. It can't be combined with --on. Link every worker you start for an item, reviewers included.",
      '--for <message id> links the worker to a question you took and are starting it to answer. The start never fails on it: the receipt says when the question could not be linked, and why.',
      'With --spec and no bound Run, a coordinator gets a new Run bound to it, named after the Task title; the receipt names the Run it created or joined.',
      'Current and existing worktrees never rerun setup; a fresh agent terminal is created unless --terminal is explicit.',
      "When reusing --terminal, omit --worktree to start in that terminal's own workspace; current means the coordinator worktree.",
      "Reusing a settled worker's terminal with --terminal before its autoReleaseAt cancels that automatic release; after it, the start is refused while the release runs.",
      'A terminal the user kept open takes --terminal work and stays kept open.',
      '--agent takes an Orca agent id enabled on the worker server, such as claude, codex, copilot, cursor, antigravity, dsh, muse, kiro, zcode, opencode, or opencode2.',
      'Without --on, an existing workspace also accepts a custom ACP agent ID from Settings → Agents. It always starts a chat using the configured settings. Omit --model and --effort.',
      '--model supports Claude, Codex, Copilot, Cursor, Antigravity, Grok, and Muse opaque provider model ids; --effort requires --model. OMP also takes its model roles and selectors (such as @worker or provider/model:level), with --effort as its thinking level. Neither can combine with --terminal. OpenCode model selection requires an existing worktree, a verified execution-host CLI, and an available model, with optional --effort (none, minimal, low, medium, high, xhigh, max, default; terminal non-default effort requires OpenCode 2.x). OpenCode 2 (opencode2) takes a provider/model id and optional --effort in Chat mode. Pi takes a provider/id --model and maps --effort to its --thinking level (off, minimal, low, medium, high, xhigh, max). DeepSeek Harness (dsh) takes a provider/model or bare model id and optional --effort in Chat mode. Other agents, including zcode, launch with the model from their own config.',
      'Finished workers close on their own unless started with --keep-open; a worker started in a new worktree (new-child or new-top-level) is kept open when the receipt says keepOpenByDefault, so release it when no one will use its chat. Each host keeps only the 10 most recent kept-open finished workers; older ones close (Keep open on the tab holds one for good).',
      'New worktrees use agent-first creation; without --setup, setup runs only when the project runs it by default, and setup that includes shared orca.yaml commands is skipped until they are approved for the repository (approve them in Orca or pass --setup run). Repository start-immediately runs setup beside the agent; wait-for-setup gates agent readiness and task input.',
      'New worktrees without --name get the name Orca gives an unnamed workspace; the receipt names it. Servers older than this change still require --name.',
      "new-child and new-top-level start from the repo's default base branch, never the caller's branch; pass --base-branch <ref> to stack on other commits. The receipt's baseRef names the ref used.",
      'Creation flags (--name, --repo, --base-branch, --display-name, --comment, --setup) are rejected for current/existing worktrees. Use exact --repo on the selected server; project/host convenience routing remains on worktree create.',
      'Without --on a start never picks a server: it runs on the Orca this command reaches. That is this machine unless --environment, ORCA_ENVIRONMENT or a pairing code selects another; --environment local pins it here. To find the server a project is set up on, run `orca project setups --environment <id>` for each server `orca host list` prints.',
      "New workers normally follow the Chat or CLI preference for new agent tabs. Workers started from a bot's home chat, and workers they start, use chat when supported even if CLI is selected. This also applies to retries and follow-ups.",
      'To reuse a running terminal agent, pass --terminal <handle>. There is no worker-start flag to force a new terminal. The start receipt records the mode and explains a fallback to a terminal.',
      'Drive every worker the same way whichever way it was started: the same orchestration verbs, the same handle. Mail, dispatch, worker-show, worker-read and the whole lifecycle behave identically. The start receipt records which one ran, for operators and telemetry.',
      'Start with worker-read --source auto. It prefers a transcript or chat history and can fall back to labeled terminal output. Use --source transcript only if the provider or session supports a transcript or chat history. Some workers have no terminal, and orca terminal commands do not accept every worker handle.',
      '--on selects only the worker server; the Run and this command remain on the current Orca server.',
      '--on any, or key=value terms (pool=, os=, class=, label=k=v, joined by commas), lets this Orca pick the least loaded live host that matches and accepts the work’s --weight (heavy by default; only light work may run on the coordinator itself); for an agent it must have that agent’s CLI and its own login, shared with no other host; `orca orchestration host-list` shows the hosts and `host-set` labels them. It fails with each host’s reason when none fits; a retry of the same request goes to the same host. With --queue-ms (up to 600000, 10 min), a start on a full pool (or one whose recipe has no capacity) waits up to that long for room instead of failing; a retry of the same request joins that wait, and a coordinator restart ends it (retry then).',
      '--weight, --profile, --ram, --disk and --cpu are optional hints and overrides, not limits: work that uses more is never stopped. On an on-demand Kubernetes pool they also size the start’s own pod (else that kind of work’s recent use, else the pool’s default size, up to the pool’s per-pod maximum). Without --profile or --ram, the RAM a start asks for is what that agent and profile used here lately (the 80th percentile of the peak of its last finished runs, once there are 3), else the profile’s default. --profile names what the work is expected to use (light 1 GiB, agent 1.5 GiB, heavy 4 GiB, typecheck 8 GiB of RAM; a start with neither --profile nor --weight counts as agent; --weight light defaults to light, heavy to heavy); --ram and --disk (e.g. 8g) set it exactly. A selector or a named host takes the start only where that fits: the host keeps a reserve (max(1.5 GiB, 10% of its RAM) and 4 GiB of disk unless host-set changes them) and any worker budget host-set gave it, and the needs of every worker this Orca runs or is starting there count, so RAM is never promised twice. Among hosts that fit, the one with the work’s repo or caches wins, then the idlest, then fixed hosts before pool members. The receipt and worker-show say why that host and why not each other one.',
      '--needs computer-use places the worker only on a fleet worker whose owner offers computer use there (orca orchestration fleet computer-use, set by a person on that host) and where it is usable now (macOS, permissions granted, session unlocked); host-list shows each host’s computer use. With the worker fleet on, placement uses fleet workers only: a paired server that is only a remote host is refused, named with --on as much as by a selector. In --tasks-file entries it is "needs": ["computer-use"].',
      '--spread starts several workers across the fleet instead of --on: here (this Orca, light work only), vms (class=server), k8s (pool=k8s), all (any), or any selector. With --count <n> (up to 64) it starts n workers of this --spec; with --tasks-file (a JSON array of worker-start objects such as {"spec": "...", "profile": "typecheck", "repo": "app", "ram": "8g"}, the other flags as defaults) one per entry. It sweeps every host once (live leases, RAM/CPU/disk/load, worker caps and budgets, pool quota or budget, project limits, account usage), plans biggest needs first on the best host for each (its repo or caches, then the idlest, then fixed hosts before pool members; never promising RAM twice), prints why each task goes where it goes and why not elsewhere, then starts them all at once. Each start re-checks its host when it runs and takes the next best if it no longer fits. A task nothing fits fails at once with the limit that blocked it, or with --queue-ms waits for room. --explain prints the plan and starts nothing. With --account spread the plan spreads agent tasks across saved accounts, never onto one at its limit.',
      "--with <dispatch> starts an agent attached to that worker: on the host and worktree it runs in (whatever --on says), counted against that host's room and budget and the project's limit, refused with the reason when the host is away or full. --role peer (default) shares the worktree with full access; tester works on the live worktree but may only read git (commits, pushes, resets, checkouts, stashes, adds are refused; its temp, cache and output go to its own directories in TMPDIR, XDG_CACHE_HOME and ORCA_ATTACHED_OUTPUT_DIR); reviewer works on its own copy of the worker's current tree (committed, uncommitted and untracked work): a clone sharing the repository's objects, with its own refs and no remote, in a Reviews folder workspace removed when it ends, with the same read-only git. Testers and reviewers start in a terminal; Claude Code ones also get deny rules for git writes (and file edits for a reviewer), a Codex reviewer Codex's read-only sandbox. A tester's shell can still write files (build output, tracked files): the git guard is not a sandbox. --keep keeps it running when its worker ends.",
      'With --on, use an exact remote selector, new-child or new-top-level (new-child and new-top-level need a remote --repo); new-child nests the server worktree under your workspace, or starts it top-level with a warning when that server is too old to nest across machines. Remote current is invalid.',
      "--retry-of needs --task naming the failed Task (--spec creates a new one). Without --worktree or --terminal, it reuses the retried Dispatch's workspace on the same machine (failing if that workspace is gone or unrecorded); repeat the same --on to retry on that computer, or pass --worktree to retry on a different machine (without --terminal, --agent defaults from the retried Dispatch, and --model/--effort carry over as a unit when neither is passed and supported on the retry target).",
      'Retrying a remote-owned Dispatch here keeps only --agent, not --model or --effort, because this Orca stores no start options for server-owned workers.',
      '--spec-file reads the spec from a file (relative to the current directory) or stdin (-) on this machine, so quotes and backticks need no shell escaping.',
      "--account runs a Claude, Claude Agent Teams or Codex worker on one saved account of the coordinator: an account id, selected (its own selected account, the default), or spread (the account with the most usage left, else the one that resets first). It never changes any computer's selected account, and the worker starts in a terminal. With --on, the worker uses that account through the coordinator's credential gateway (the login itself stays on the coordinator); it needs a host at trust restricted or above, a running gateway and a server that supports it. Without --account such a worker follows your selected account: when you switch, it moves at its next model call; with an account id or spread it stays on that account. When the gateway cannot serve a host, the worker runs on that host's own login and the receipt says so.",
      '--keep-open keeps the worker open after it finishes, as worker-keep-open does right after start.',
      'The call exits 0 for ready, and in the concise view for a start whose turn was not yet observed (--full exits 1 for anything but ready). Failed or outcome_unknown exits 1 and JSON includes stage/failedStage, setup, effects, residualResources, and recovery commands when needed.'
    ]
  },
  {
    path: ['orchestration', 'worker-show'],
    summary: 'Inspect one supervised worker Dispatch',
    rootHelp: { section: 'Orchestration', summary: 'Inspect one supervised worker' },
    usage: 'orca orchestration worker-show --dispatch <dispatch_id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch'],
    notes: [
      'A Dispatch created by orchestration dispatch is shown as unsupervised and reports the exact adopted terminal when its identity is still provable.',
      'observation.agentWait names a worker parked on a prompt only a human can answer, with the evidence that proved it (hook, prompt-text, or title). Null means Orca looked and found no wait. An absent field means it never looked — an older host, an unverifiable worker identity, an unreadable pane, or an agent probe that did not answer in time — and never means the worker is not waiting. A waiting worker is healthy, not failed.'
    ]
  },
  {
    path: ['orchestration', 'worker-read'],
    summary: 'Read bounded output from one supervised worker',
    rootHelp: { section: 'Orchestration' },
    usage:
      'orca orchestration worker-read --dispatch <dispatch_id> [--source <auto|transcript|terminal>] [--cursor <cursor>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'source', 'cursor', 'limit'],
    notes: [
      'The default --source auto prefers a transcript or chat history and can fall back to labeled terminal output when available.',
      'Explicit --source transcript requires a transcript or chat history from the provider or session. If none is available, it can return transcript_required.',
      'For a worker with terminal output, retry without --cursor using --source auto or --source terminal. Otherwise, check the worker_done report or Task result.',
      'A Dispatch created by orchestration dispatch reads from its adopted terminal with worker status unsupervised.',
      'After release, worker-read needs the original transcript or chat history unless an older release saved a copy. Read terminal output before release.',
      'A cursor is tied to its source. Omit --cursor to switch sources or start over after source_changed.'
    ]
  },
  {
    path: ['orchestration', 'worker-stop'],
    destructive: true,
    summary: 'Fence one Dispatch and stop its supervised agent terminal and its helpers',
    rootHelp: {
      section: 'Orchestration',
      summary: 'Fence one Dispatch; stop its supervised worker and its helpers'
    },
    usage:
      'orca orchestration worker-stop --dispatch <dispatch_id> [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'retry-request'],
    notes: [
      'A Dispatch created by orchestration dispatch is fenced without closing its unsupervised terminal process.',
      'A worker attached with worker-start --terminal to a terminal that start did not create is fenced and its terminal stays open; to stop it, run terminal close --terminal <handle> with the handle from worker-show.',
      'processAction closed_agent_terminal means Orca issued the close (do not also run terminal close); stop_unknown exits 1 and may still report it when the agent exit was not proven.',
      'Also stops every helper it started and theirs, listed in helpers; a helper the user kept open is listed and keeps running.',
      'Also closes the startup tabs its start opened, the setup terminal once setup has finished (a failed setup stays open), and terminals its agent created without --keep-open; a setup still running keeps running.',
      'Never deletes the worktree or touches unrelated processes.'
    ]
  },
  {
    path: ['orchestration', 'worker-move'],
    summary:
      'Move a worker to another computer at its next rest, keeping its work and conversation',
    usage:
      'orca orchestration worker-move --dispatch <dispatch_id> (--to <server|here> [--repo <selector>] [--force | --lost] | --cancel) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'to', 'repo', 'force', 'lost', 'cancel', 'from'],
    booleanFlags: ['lost', 'cancel'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'Stops the worker where it runs, archives its last turn (unpushed commits, uncommitted and untracked files, the agent conversation, unread mail) and resumes it on --to as a retry of the same Task.',
      '--to names a paired server, or here for this computer. Both must reach the same session archive.',
      'A worker in a turn is queued: it moves when the turn ends (one queued move per worker, a newer one replaces it), and a move that cannot run then is dropped with the reason. --force cuts the turn instead. Without the Fleet setting on, a worker in a turn is refused as before.',
      '--cancel drops the move queued for --dispatch.',
      'Git-ignored files (dependencies, build output) are not moved; the target runs the project setup.',
      'The old worktree is kept on the source until you release it.',
      '--lost resumes a worker from its newest archived turn without stopping it on its server: only once its lease says lost (Kubernetes evidence, server-lost by a person, or away past ORCA_FEDERATION_AWAY_MAX_MS), or when a person asks in the app and the server does not answer.'
    ]
  },
  {
    // Gated by a user setting; the escalation names it only when on, so group help never does.
    path: ['orchestration', 'approve'],
    hidden: true,
    summary:
      "Allow a worker's permission prompt with a reason, when the user lets coordinators approve",
    usage:
      'orca orchestration approve --dispatch <dispatch_id> --prompt <approval_id> --reason <text> [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'prompt', 'reason', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      "Refused unless the user turned on Let coordinators approve worker permission prompts in Orca's settings on the machine running the worker; the escalation shows this command only then.",
      "The user still sees Allow and Deny; the first answer wins. A prompt the worker's agent lets only a person approve is refused and stays with the user.",
      "Orca picks the prompt's own allow-once option, never a standing rule."
    ]
  },
  {
    path: ['orchestration', 'deny'],
    summary: "Deny a worker's permission prompt with a reason; the worker carries on",
    usage:
      'orca orchestration deny --dispatch <dispatch_id> --prompt <approval_id> --reason <text> [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'prompt', 'reason', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'The approval id is in the escalation that reported the prompt. Agents can allow one only with orchestration approve, when the user allows it.',
      "Orca picks the prompt's own refuse-once option, never a standing rule or a stop, and refuses when there is none.",
      "When the agent's prompt takes no message, the reason reaches the worker as its next mail."
    ]
  },
  {
    path: ['orchestration', 'worker-abandon'],
    summary: 'Fence a worker without claiming its process stopped',
    rootHelp: {
      section: 'Orchestration',
      summary: 'Fence an uncertain worker without claiming it stopped'
    },
    usage:
      'orca orchestration worker-abandon --dispatch <dispatch_id> [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'retry-request'],
    notes: [
      'Retains all possibly-live resources and performs no process or filesystem action: a live agent keeps running and can keep changing files.',
      'To cancel a live worker, run worker-stop instead; it cannot stop a worker already abandoned. The warning names how to check that agent and stop it by hand.'
    ]
  },
  {
    path: ['orchestration', 'worker-release'],
    destructive: true,
    summary: 'Release the terminal of one settled supervised worker',
    rootHelp: { section: 'Orchestration' },
    usage:
      'orca orchestration worker-release --dispatch <dispatch_id> [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'retry-request'],
    notes: [
      'Post-completion cleanup for a settled (succeeded or failed) worker; closes only the exact coordinator-owned agent terminal of that worker.',
      'A settled Dispatch created by orchestration dispatch has no owned terminal resource and is reported retained without process action.',
      "worker-read afterwards reads the worker's own transcript or chat history while it still exists; a worker with none, or whose original is gone, reads as no longer available.",
      "Also closes the startup tabs the worker's start opened, the setup terminal once setup has finished (a failed setup stays open), and terminals its agent created without --keep-open; a setup still running keeps running.",
      'Never closes reused or pre-existing terminals, terminals the user kept open, or unproven identities.',
      "Clears a Keep open the user chose in the app only when Orca confirms that the worker's process exited and its worktree was deleted; otherwise the worker stays kept.",
      'Idempotent: repeating the call reports already_released. Only release_unknown exits 1; retained, release_pending, and already_released exit 0.',
      'On a runtime that advertises orchestration.worker-auto-release.v1, an accepted worker_done already schedules this release about 2 minutes later (autoReleaseAt in worker-show and worker-list); call it only to release sooner or to clear a worker-keep-open. Chat workers follow autoReleaseAt too. autoReleaseAt is absent while its agent works again, and set afresh when it next goes idle.'
    ]
  },
  {
    path: ['orchestration', 'worker-keep-open'],
    summary: 'Keep a worker open after it finishes',
    rootHelp: { section: 'Orchestration' },
    usage:
      'orca orchestration worker-keep-open --dispatch <dispatch_id> [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'retry-request'],
    notes: [
      "Records a durable exception that a later explicit worker-release clears; a Keep open the user chose in the app clears only once the worker's process exited and its worktree was deleted.",
      'Cancels the automatic release an accepted worker_done schedules; it also works on an active worker, before it reports.',
      'For a worker on a connected server, the retain is recorded on that server when it supports automatic release.',
      'A settled Dispatch created by orchestration dispatch has no owned terminal resource and is reported retained without process action.',
      'Performs no process or filesystem action.'
    ]
  },
  {
    // Old name of worker-keep-open; hidden so it runs for existing scripts but is never suggested.
    path: ['orchestration', 'worker-retain'],
    hidden: true,
    summary: 'Keep a worker open after it finishes (old name of worker-keep-open)',
    usage:
      'orca orchestration worker-retain --dispatch <dispatch_id> [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dispatch', 'retry-request']
  },
  {
    path: ['orchestration', 'worker-list'],
    summary: 'List supervised worker terminal resource accounting',
    rootHelp: { section: 'Orchestration', summary: 'Report worker terminal resource accounting' },
    usage:
      'orca orchestration worker-list [--run <run_id>] [--terminal-state <active|reclaimable|retained|release_pending|release_unknown|released>] [--include-remote] [--on <server>] [--cursor <cursor>] [--limit <1-100>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'run',
      'terminal-state',
      'include-remote',
      'on',
      'cursor',
      'limit'
    ],
    notes: [
      'Terminal state is process accounting and is reported separately from Task status; a completed Task can still own a live terminal.',
      'A reclaimable worker with resource.autoReleaseAt is released automatically at that time unless it is reused with worker-start --terminal or kept open (worker-keep-open, worker-start --keep-open, or the user).',
      'Context-only Dispatches created by orchestration dispatch are included as unsupervised with terminal state retained.',
      'Returns at most 100 local rows, newest first, by default; --include-remote adds connected-server observations when the host supports fleet listing. Continue with the opaque nextCursor value unchanged.',
      'Without --run the list is scoped to the Run bound to the calling terminal, and to every Run when there is no binding; the receipt reports which in scope.source (flag, bound, or all).',
      "--on <server> lists that paired server's own workers for your Run there (or all of them without a Run), paged with its own cursor."
    ]
  }
]
