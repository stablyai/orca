// Private build only: `orca cloud bots …` command specs (handlers in cloud-bots.ts).
import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const BOTS_NOTE =
  'Cloud bots run in Orca Cloud with your team’s grants. These commands use your `orca cloud login` API key (it needs the bots:read scope, and bots:write to ask or stop) and do not need the Orca app running. Creating, configuring and turning on a bot is done in the Orca app.'
const JSON_NOTE =
  '--json prints { ok, schemaVersion: 1, result }; failures print { ok: false, error: { code, message, data } }. list, show, runs and inspect add result.team ({ orgId }), the team these credentials act for.'
const BOT_ARG_NOTE = '<bot> is a bot id (cb_…) or its exact name.'
const RUN_ARG_NOTE =
  '<run> is a run id (cbr_…) from `orca cloud bots runs`, or a run link: orca://cloud-bots/link?t=… or a Slack …/cb/… link. A link you can’t see reads as not found, like an unknown id.'
const PHASES_NOTE =
  'Run states: Queued, Starting, Working, Waiting, Needs you, Opening PR, Waiting to merge, Finished, Failed, Stopped.'

export const CLOUD_BOTS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['cloud', 'bots', 'list'],
    summary: 'List the cloud bots you can use, with what you can do with each',
    usage: 'orca cloud bots list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [BOTS_NOTE, JSON_NOTE],
    examples: ['orca cloud bots list', 'orca cloud bots list --json']
  },
  {
    path: ['cloud', 'bots', 'show'],
    summary: 'Show one cloud bot: its state, where to reach it and what you can do',
    usage: 'orca cloud bots show <bot> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'bot'],
    positionalArgs: ['bot'],
    notes: [BOT_ARG_NOTE, JSON_NOTE],
    examples: ['orca cloud bots show "Release bot"']
  },
  {
    path: ['cloud', 'bots', 'runs'],
    summary: 'List cloud bot runs you can see, newest first',
    usage:
      'orca cloud bots runs [--bot <bot>] [--needs-me] [--phase <state>] [--limit <n>] [--before <ms>] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'bot', 'needs-me', 'phase', 'limit', 'before'],
    booleanFlags: ['needs-me'],
    notes: [
      '--needs-me lists only runs waiting on you (a question, a review or a blocker).',
      `--phase takes the API state (queued, provisioning, working, waiting_capacity, needs_you, publishing, waiting_merge, finished, failed, stopped). ${PHASES_NOTE}`,
      BOT_ARG_NOTE,
      JSON_NOTE
    ],
    examples: ['orca cloud bots runs --needs-me', 'orca cloud bots runs --bot "Release bot" --json']
  },
  {
    path: ['cloud', 'bots', 'inspect'],
    summary: 'Show one cloud bot run: state, tasks, worktrees and pull requests',
    usage: 'orca cloud bots inspect <run> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'run'],
    positionalArgs: ['run'],
    notes: [
      'Worktrees list each task’s cloud workspace, its branch, who is writing to it and whether it is kept. Open a worktree you took over in the Orca app.',
      PHASES_NOTE,
      RUN_ARG_NOTE,
      JSON_NOTE
    ],
    examples: [
      'orca cloud bots inspect cbr_0123456789abcdef01234567',
      "orca cloud bots inspect 'orca://cloud-bots/link?t=AbCdEfGhIjKlMnOpQrStUv' --json"
    ]
  },
  {
    path: ['cloud', 'bots', 'stop'],
    summary: 'Stop a cloud bot run',
    usage: 'orca cloud bots stop <run> [--idempotency-key <key>] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'run', 'idempotency-key'],
    positionalArgs: ['run'],
    notes: [
      'Needs stop access on the bot (its admins and the person who asked). Work already pushed stays on its branch. Needs the bots:write scope.',
      RUN_ARG_NOTE,
      JSON_NOTE
    ],
    examples: ['orca cloud bots stop cbr_0123456789abcdef01234567']
  },
  {
    path: ['cloud', 'bots', 'open'],
    summary: 'Open a cloud bot run’s worktree in the Orca app, after you take it over',
    usage: 'orca cloud bots open <run> [--task <key>] [--no-launch] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'run', 'task', 'no-launch'],
    booleanFlags: ['no-launch'],
    positionalArgs: ['run'],
    notes: [
      'Resolves the task’s worktree (its cloud workspace, branch and who writes to it) and hands it to the Orca app with orca://cloud-bots/run?id=…&task=…, only when the active takeover is yours; Orca asks once before opening it. It never takes over by itself: take the task over in the Orca app first.',
      '--task picks the task when the run has more than one worktree. --no-launch prints the link instead of opening the app (inside an Orca Cloud workspace it is always printed).',
      RUN_ARG_NOTE,
      JSON_NOTE
    ],
    examples: ['orca cloud bots open cbr_0123456789abcdef01234567 --task fix-retry-test']
  },
  {
    path: ['cloud', 'bots', 'ask'],
    summary: 'Ask a cloud bot to do something, or follow up in one of its runs',
    usage:
      'orca cloud bots ask (<bot> | --run <run>) --text <text> [--no-pr] [--wait [--timeout <seconds>] [--progress text|json|none]] [--idempotency-key <key>] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'bot',
      'run',
      'text',
      'no-pr',
      'wait',
      'timeout',
      'progress',
      'idempotency-key'
    ],
    booleanFlags: ['no-pr'],
    positionalArgs: ['bot'],
    notes: [
      'With <bot> a new run starts; with --run the text goes to that run’s conversation. --no-pr keeps the work on its branch without opening a pull request. Needs the bots:write scope.',
      '--wait follows the run until it finishes or needs you (default timeout 60 minutes), then prints the bot’s replies. State changes go to stderr.',
      'A retry with the same --idempotency-key never sends the message twice.',
      BOT_ARG_NOTE,
      RUN_ARG_NOTE,
      JSON_NOTE
    ],
    examples: [
      'orca cloud bots ask "Release bot" --text "Fix the flaky retry test" --wait',
      'orca cloud bots ask --run cbr_0123456789abcdef01234567 --text "Also update the docs"'
    ]
  }
]
