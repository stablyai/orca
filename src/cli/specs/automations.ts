import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TRIGGER_REPEATS_NOTE } from './automation-trigger-hints'
import { AUTOMATION_QUEUE_COMMAND_SPECS } from './automation-queue'

const THREAD_RESULTS_NOTE =
  '--results-to thread requires --runs-in new. Only Slack, GitHub or Linear events can start these automations. They cannot have a schedule.'

const AUTOMATION_TARGET_FLAGS = [
  'repo',
  'workspace',
  'project',
  'host',
  'project-host-setup',
  'source-context',
  'workspace-mode',
  'base-branch',
  'setup'
]
const AUTOMATION_SCHEDULE_FLAGS = ['trigger', 'schedule', 'time', 'day', 'timezone']
const AUTOMATION_PRECHECK_FLAGS = ['precheck', 'precheck-timeout']
const AUTOMATION_STATE_SWITCHES = ['enabled', 'disabled', 'reuse-session', 'fresh-session']
const AUTOMATION_STATE_FLAGS = [
  ...AUTOMATION_STATE_SWITCHES,
  'steps-file',
  'missed-run-grace-minutes',
  'input-wait-timeout-minutes'
]

export const AUTOMATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['automations', 'list'],
    summary: 'List scheduled Topo automations',
    usage: 'topo automations list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['topo automations list', 'topo automations list --json']
  },
  {
    path: ['automations', 'show'],
    summary: 'Show one Topo automation',
    usage: 'topo automations show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['topo automations show 2f9e...', 'topo automations show --id 2f9e... --json']
  },
  {
    path: ['automations', 'create'],
    summary: 'Create a scheduled Topo automation',
    usage:
      'topo automations create --name <name> (--trigger <preset|cron|rrule> | --on "<source>.<event> ..."... | --once --by <time> with --bot) --prompt <text> (--provider <agent> [--setup run|skip] [--repo <selector>|--workspace <selector>|--project <id-or-name> [--host <host>]|--project-host-setup <id>] | --bot <name> [--agent <agent> [--model <id>] [--effort <level>]] [--runs-in new|chat|chat:<id>] [--results-to chat|thread|none|channel:<channel>] [--once [--by <time>]] [--item <n>]) [--precheck <command>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'item',
      'name',
      'prompt',
      'provider',
      'extra-agent-args',
      'bot',
      'agent',
      'model',
      'effort',
      'runs-in',
      'results-to',
      'on',
      'once',
      'by',
      ...AUTOMATION_PRECHECK_FLAGS,
      ...AUTOMATION_TARGET_FLAGS,
      ...AUTOMATION_SCHEDULE_FLAGS,
      ...AUTOMATION_STATE_FLAGS
    ],
    notes: [
      '--trigger accepts a preset: hourly, daily, weekdays or weekly (--time HH:MM, default 09:00; --day 0-6 for weekly, default 1 = Monday), e.g. --trigger daily --time 08:30. Or a 5-field cron expression, e.g. --trigger "*/10 * * * *" (every 10 minutes) or "0 9 * * 1-5" (weekdays at 9:00). Or an RRULE: FREQ=HOURLY with BYMINUTE (FREQ=HOURLY;BYMINUTE=15), FREQ=DAILY with BYHOUR and BYMINUTE (FREQ=DAILY;BYHOUR=9;BYMINUTE=0), or FREQ=WEEKLY with BYDAY, BYHOUR and BYMINUTE (FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0), with no RRULE: prefix, DTSTART, UNTIL or COUNT. Times are the host\'s local time unless --timezone names a zone.',
      TRIGGER_REPEATS_NOTE,
      'When --repo is omitted, the CLI uses the enclosing Topo worktree when one can be resolved from cwd.',
      'Use --project, or --project-host-setup, to run on a specific project host setup. --project takes the project id or the display name from `topo project list`, and --host is only needed when the project is set up on more than one host.',
      '--host takes local, ssh:<target-id>, runtime:<environment-id>, or the bare host name `topo host list` prints for any of them.',
      'Use --source-context with a JSON TaskSourceContext when task/provider data should come from a specific host/account; pass null on edit to clear it.',
      'Use --workspace to run in an existing worktree. With --repo or a project target, the automation creates a new worktree per run; with no target, a local create runs in the current Topo worktree unless you pass --workspace-mode new-per-run.',
      'Use --setup run|skip for repository setup on new-per-run automations. Explicit choices override the repository setup policy and need a host running current Topo. When omitted on create, no choice is saved; current Topo skips setup.',
      'Use --precheck to run a command only before scheduled runs; exit code 0 continues, any other exit, error, or timeout skips the run.',
      'Use --precheck-timeout <seconds> to set the time limit (default 60 seconds). Skips appear in Topo run history and topo automations runs --id <automation-id> as skipped_precheck.',
      'Run now in Topo and topo automations run intentionally bypass the precheck so you can test or override the scheduled condition.',
      'Use --input-wait-timeout-minutes <n> to set how long a run waits for you to answer the agent (a question, an approval, or a hooks review) before it fails (default 1440, 24 hours).',
      'Use --reuse-session only with existing-workspace automations to submit later runs to the previous live automation session when it is still available. Use --fresh-session to disable reuse.',
<<<<<<< HEAD
      'Use --steps-file <path> for a multi-step workflow: a JSON list of steps. Agent steps ({"id","kind":"agent","prompt"} plus optional "agentId", "model", "continueSession": true, "returns": <JSON schema with type/properties/required/items/enum>) can reference {{previous.output}} and {{steps.<id>.output}} (or .output.<field> of a returns value). Approval steps ({"id","kind":"approval","title"} plus optional "choices", "stopChoices", "timeoutMinutes") wait for topo automations approve. The first step must be an agent step; workflows run in Chat, and --prompt defaults to the first step\'s prompt. On edit, a file holding [] clears the steps.',
      "Use --bot <name> to run as a bot, in its folder with its agent; --provider and the project flags do not apply. --runs-in new (default) starts a new conversation each run, except that one made from a chat other than its Home Chat runs in that chat, so its results reach whoever asked there, and one made from a group room runs in that room as its owner's post; chat continues the bot's Chat; chat:<id> (from `topo bot chats`) continues that chat, and a run fails if it was closed. --results-to says where the result goes: chat (the default), thread, none, channel:<channel> (a #name, link or id), or linear:<issue> (a bot on Linear; ENG-123 or a link); keep the default unless asked for another place. thread answers in the Slack thread, pull request or issue the event happened on, where the run can also post updates with `topo bot reply`; it is the default for eligible event-only automations that start a new conversation, except for --once. create and show print where the result goes as `results to:`.",
=======
      "Use --bot <name> to run as a bot, in its folder with its agent; --provider and the project flags do not apply. --runs-in new (default) starts a new conversation each run, except that one made from a chat other than its Home Chat runs in that chat, so its results reach whoever asked there, and one made from a group room runs in that room as its owner's post (only the human owner, or that room seat's own bot from the room or its owner's chats, can create or edit one that runs in a group room); chat continues the bot's Chat; chat:<id> (from `orca bot chats`) continues that chat, and a run fails if it was closed. --results-to says where the result goes: chat (the default), thread, none, channel:<channel> (a #name, link or id), or linear:<issue> (a bot on Linear; ENG-123 or a link); keep the default unless asked for another place. thread answers in the Slack thread, pull request or issue the event happened on, where the run can also post updates with `orca bot reply`; it is the default for eligible event-only automations that start a new conversation, except for --once. create and show print where the result goes as `results to:`.",
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
      THREAD_RESULTS_NOTE,
      'Use --on "<source>.<event> [in=<place>,<place>] [subject=<one>] [contains="<text>"] [from=<people>] [except=<people>]" (repeatable, bots only) to start a run each time the event happens, whoever does it (from= narrows it to some people, by @name or id, and except= leaves some out; project= keeps a Linear rule to issues in those projects; on=mine keeps a slack.reaction to reactions on your own messages); it takes the place of --trigger, and both together are refused (make two automations for a schedule and events). `topo automations trigger-options` lists the events, and `topo bot connectors` the bot\'s workspaces and teams as refs for in=.',
      "Use --agent <agent> [--model <id>] [--effort <level>] (bots only, with --runs-in new) to run a bot's automation on another agent or model than the bot's own; it keeps the bot's folder, memory, connectors and results. Use it instead of a project automation when a bot's job needs another model. Without --agent, --model and --effort apply to the bot's current agent.",
      'Use --item <n> (bots only) to link the automation to your item n, so the item shows what will wake you for it.',
      "Use --once (bots only) for a wait: it runs a single time, on the first matching --on event, and is then deleted. Add --by <ISO time> to also run it at that time if no event came first; the run's prompt then says the deadline came. Without --by it wakes on the event, or once after 7 days if nothing came. With --runs-in chat or no run target, a wait runs in the chat that made it (or the bot's Chat if made elsewhere, or if that chat is closed when it fires) and reports there; one made while replying in a thread answers in that thread, so leave out --runs-in and --results-to for it (and --agent, --model and --effort: it runs on that chat's agent): with --runs-in new or chat:<id> it won't answer in that thread. --results-to channel:<channel> or linear:<issue> adds a copy of the result there (in a channel, a new top-level post); none adds none and doesn't stop that thread answer; thread (with --runs-in new) answers in the event's thread, running in the chat that owns it when one is open. With --by and no --on it is a one-time reminder.",
      'Use --extra-agent-args="--model opus --effort high" to add arguments after the host\'s default agent Arguments on each fresh run. Only model, effort, and a few safe options are accepted (Antigravity, Claude, Codex, CodeBuddy, Copilot, Cursor, Grok, OMP, Pi); extras cannot be combined with --reuse-session. On edit, --extra-agent-args= clears them.'
    ],
    examples: [
      'topo automations create --name "Daily review" --trigger daily --prompt "Review open changes" --provider codex',
      'topo automations create --name "Weekday triage" --trigger "0 9 * * 1-5" --prompt "Triage issues" --provider claude --repo my-repo',
      'topo automations create --name "PR review" --trigger hourly --precheck "gh pr list --json number -q .[0].number" --prompt "Review requested PRs" --provider codex',
      'topo automations create --name "Docs pass" --trigger daily --prompt "Tidy the docs" --provider claude --extra-agent-args="--model opus --effort high --add-dir docs"',
      'topo automations create --name "Nora\'s reply in #topo" --bot ranger --once --by <deadline, as YYYY-MM-DDTHH:MM:SS±HH:MM> --prompt "Tell me what Nora said; if the deadline came first, remind me he hasn\'t replied" --on "slack.message subject=<thread link> from=@nora"',
      'topo automations create --name "Stretch break" --bot ranger --once --by <now plus 10 minutes, as YYYY-MM-DDTHH:MM:SS±HH:MM> --prompt "Remind me to stretch"',
      'topo automations create --name "Stall investigator" --bot ranger --trigger "*/30 * * * *" --agent codex --model gpt-6.1-terra --effort high --results-to channel:C0123ABCD --prompt "Investigate stalls"',
      'topo automations create --name "Deploy pings" --bot ranger --prompt "Answer the deploy question" --on "slack.mentioned in=C0123ABCD contains=deploy"'
    ],
    repeatableFlags: ['on']
  },
  {
    path: ['automations', 'watch-pr'],
    summary: 'Wait on a pull request until its next step is due',
    usage:
      'topo automations watch-pr <owner/repo#n> --bot <name> [--by <time> | --for <length>] [--prompt <text>] [--name <name>] [--agent <agent> [--model <id>] [--effort <level>]] [--runs-in new|chat|chat:<id>] [--results-to chat|thread|none|channel:<channel>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'pr',
      'by',
      'for',
      'prompt',
      'name',
      'bot',
      'agent',
      'model',
      'effort',
      'runs-in',
      'results-to'
    ],
    positionalArgs: ['pr'],
    notes: [
      "One --once wait (see `topo automations create --help`) on github.ci_finished (ci_passed and ci_failed where the bot's Topo Cloud doesn't send it yet), pr_conflicted, pr_merged, pr_closed, review, review_comment and comment for that pull request. It runs once, on the first of them, and is then deleted; to keep watching, run watch-pr again.",
      'It also runs at its deadline if nothing came first: 2 hours after it is made, unless --by <ISO time> or --for <length> (45m, 2h, 1h30m, up to a year) says otherwise. That run is told the deadline came, and to read the pull request fresh before acting.',
      "With --runs-in chat or no run target, the wait stays in the bot chat that made it and falls back to the bot's Home Chat if needed.",
      'The name defaults to "PR <owner/repo#n>". Without --prompt, the run reads the pull request and says what it needs next.'
    ],
    examples: [
      'topo automations watch-pr brandonhsz/Topoductor#482 --bot ranger --prompt "Fix what fails, then say when it is ready to merge"',
      'topo automations watch-pr https://github.com/brandonhsz/Topoductor/pull/482 --bot ranger --for 45m'
    ]
  },
  {
    path: ['automations', 'edit'],
    summary: 'Edit a Topo automation',
    usage:
      'topo automations edit <id> [--name <name>] [--trigger <preset|cron|rrule|none>] [--on "<source>.<event> ..."|none]... [--setup run|skip] [--agent <agent>|bot] [--model <id>] [--effort <level>] [--runs-in new|chat|chat:<id>] [--results-to chat|thread|none|channel:<channel>|linear:<issue>] [--once [--by <time>]] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'name',
      'prompt',
      'provider',
      'extra-agent-args',
      'on',
      'agent',
      'model',
      'effort',
      'runs-in',
      'results-to',
      'once',
      'by',
      ...AUTOMATION_PRECHECK_FLAGS,
      ...AUTOMATION_TARGET_FLAGS,
      ...AUTOMATION_SCHEDULE_FLAGS,
      ...AUTOMATION_STATE_FLAGS,
      'max-parallel-runs'
    ],
    booleanFlags: ['once', ...AUTOMATION_STATE_SWITCHES],
    positionalArgs: ['id'],
    repeatableFlags: ['on'],
    notes: [
      "--on replaces the bot automation's events; --on none removes them. --trigger none removes the schedule, leaving its events.",
      '--runs-in and --results-to change where a bot automation runs and where its results go, as on create; the automation keeps its id and run history.',
      THREAD_RESULTS_NOTE,
      'To run a thread-reply automation in an existing chat, also change --results-to in the same edit.',
      "--agent, --model and --effort change a bot automation's own agent: --model or --effort alone keeps its agent and other choices; another --agent starts that agent on its defaults; --agent bot goes back to the bot's agent.",
      'Use --setup run|skip only for new-per-run automations. Omit it to preserve the saved setup choice.',
      'Omit --precheck to keep the saved precheck and its timeout; pass --precheck-timeout alone to retime the saved command, or --precheck "" to remove the precheck.',
      'Omit --base-branch to keep the saved base branch; pass --base-branch= or --base-branch "" to go back to the repository default base (--base-branch= is safer on Windows PowerShell 5.1).',
      'Use --max-parallel-runs <1-8> to skip scheduled checks (recorded as at capacity) while that many of its Harness flows or runs are active, including flows in workspaces created from its run workspaces; --max-parallel-runs none removes the limit, which is the default.'
    ],
    examples: [
      'topo automations edit 2f9e... --disabled',
      'topo automations edit --id 2f9e... --trigger "30 * * * *" --json',
      'topo automations edit 2f9e... --extra-agent-args=',
      'topo automations edit 2f9e... --on "slack.mentioned in=C0123ABCD" --on "slack.reaction in=C0123ABCD contains=:rocket:"',
      'topo automations edit 2f9e... --runs-in chat --results-to channel:C0123ABCD',
      'topo automations edit 2f9e... --runs-in chat:9b12... --results-to chat',
      'topo automations edit 2f9e... --agent bot',
      'topo automations edit 2f9e... --max-parallel-runs 2'
    ]
  },
  {
    path: ['automations', 'trigger-options'],
    summary: 'List the events a bot automation can start on',
    usage:
      'topo automations trigger-options [--bot <name>] [--source slack|github|linear] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'source', 'bot'],
    notes: ["Use --bot to see which sources that bot's connectors let it start on."],
    examples: [
      'topo automations trigger-options --bot Ranger',
      'topo automations trigger-options --source github'
    ]
  },
  {
    path: ['automations', 'remove'],
    aliases: [['automations', 'delete']],
    destructive: true,
    summary: 'Remove a Topo automation and its run history',
    usage: 'topo automations remove <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['topo automations remove 2f9e...', 'topo automations remove --id 2f9e... --json']
  },
  {
    path: ['automations', 'run'],
    summary: 'Run a Topo automation now',
    usage: 'topo automations run <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      'Use the full automation UUID from topo automations list; shortened prefixes are not accepted.',
      'Like Run now in Topo, this manually starts a run without executing the precheck; prechecks gate scheduled runs only.',
      'A queued or dispatching run has been accepted but may not have a workspace or terminal yet. Use topo automations runs --id <automation-id> to follow its progress.'
    ],
    examples: [
      'topo automations run 497bafa9-5a97-4f85-9e48-2b211b8f31fa',
      'topo automations run --id 497bafa9-5a97-4f85-9e48-2b211b8f31fa --json'
    ]
  },
  {
    path: ['automations', 'cancel-run'],
    summary: 'Cancel an automation run Topo still shows as running',
    usage: 'topo automations cancel-run <automation-id> --run <run-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'run'],
    positionalArgs: ['id'],
    notes: [
      'Marks a started (dispatched) run as failed so it no longer counts as running, for example one a Topo restart left stuck. A run still starting is refused until it has started. It does not stop an agent that is still working; close its chat or terminal for that.',
      'A run that already finished is left as it is.'
    ],
    examples: ['topo automations cancel-run 2f9e... --run 8c1d... --json']
  },
  {
    path: ['automations', 'runs'],
    summary: 'List automation run history',
    usage:
      'topo automations runs [--id <automation-id>] [--limit <n>] [--cursor <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit', 'cursor'],
    notes: [
      'Without --limit or --cursor, reads the whole history in pages, so a large history from a paired server still fits in its replies.',
      'With --limit or --cursor, prints one page (newest first, at most 100 runs) and its nextCursor; pass that as --cursor for the next page.',
      'A waiting_for_input run is blocked on you: open its session in Topo (desktop or mobile) to answer, and Topo keeps watching it until it finishes.'
    ],
    examples: [
      'topo automations runs',
      'topo automations runs --id 2f9e... --json',
      'topo automations runs --limit 20 --json'
    ]
  },
  {
    path: ['automations', 'resume'],
    summary: 'Resume a paused workflow run at its failed step',
    usage: 'topo automations resume <run-id> [--id <automation-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run-id', 'id'],
    positionalArgs: ['run-id'],
    notes: [
      'A workflow run pauses when a step fails. Resume retries that step; completed steps are never sent again.',
      'Without --id the CLI finds the run in the automation history.'
    ],
    examples: [
      'topo automations resume 7c1d...',
      'topo automations resume 7c1d... --id 2f9e... --json'
    ]
  },
  {
    path: ['automations', 'cancel'],
    summary: 'Cancel a started, waiting or paused automation run',
    usage: 'topo automations cancel <run-id> [--id <automation-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run-id', 'id'],
    positionalArgs: ['run-id'],
    notes: ['No later workflow step starts. An agent turn already in flight finishes in its chat.'],
    examples: ['topo automations cancel 7c1d...']
  },
  {
    path: ['automations', 'approve'],
    summary: 'Answer a workflow approval step',
    usage: 'topo automations approve <run-id> --choice <choice> [--id <automation-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run-id', 'id', 'choice'],
    positionalArgs: ['run-id'],
    notes: [
      'Choices are matched without regard to case. Approval steps default to Approve / Reject, where Reject stops the run.'
    ],
    examples: ['topo automations approve 7c1d... --choice approve']
  },
  ...AUTOMATION_QUEUE_COMMAND_SPECS
]
