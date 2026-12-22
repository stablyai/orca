import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

// Hidden until the bot preamble teaches them; the owner's panel comes with it.
const ITEM_NOTES = [
  "Run from a bot's chat: the item belongs to that bot and chat. Numbers are per computer; --environment reads another one.",
  'Each text flag has a -file twin that reads a file or - (stdin), so quotes and backticks need no escaping.'
]

const WRITE_FLAGS = GLOBAL_FLAGS

export const BOT_ITEM_ASK_BOOLEAN_FLAGS = ['multi'] as const

export const BOT_ITEM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'item', 'add'],
    hidden: true,
    summary: 'Track a deliverable or a decision for your owner as an item',
    usage:
      'orca bot item add --title <text> [--description <markdown>] [--done-means <text>] [--status planned|in-progress] [--link <ref>]... [--for bot:<name>] [--chat <id>] [--json]',
    allowedFlags: [
      ...WRITE_FLAGS,
      'title',
      'description',
      'description-file',
      'done-means',
      'done-means-file',
      'status',
      'link',
      'for',
      'chat'
    ],
    repeatableFlags: ['link'],
    notes: [
      ...ITEM_NOTES,
      'Before adding an item about a PR, issue or thread, run `orca bot item list --link <it>`; if one already covers it, update that item.',
      'For work already underway, --link its workers (dispatch:<ctx_id>) and its PR by full URL when known; workers started later with `worker-start --item <n>` link themselves.',
      '--for bot:<name> makes the item for another bot, in its Home Chat or --chat; --chat alone makes it in another of your own chats. Either is sent as a request, carrying whom your turn is for, and a refused request makes no item.'
    ]
  },
  {
    path: ['bot', 'item', 'set'],
    hidden: true,
    summary: "Change an item's title, description, done-means or status",
    usage:
      'orca bot item set <id> [--expected-version <n>] [--title <text>] [--description <markdown>] [--done-means <text>] [--status planned|in-progress|waiting|needs-you|done|canceled] [--comment <text> [--file <path>]...] [--ask <question> [--option <label>[ | <detail>]]... [--recommended <n>] [--multi]]... [--note <why>] [--reason <why>] [--force] [--json]',
    repeatableFlags: ['ask', 'option', 'recommended', 'file'],
    booleanFlags: [...BOT_ITEM_ASK_BOOLEAN_FLAGS, 'force'],
    allowedFlags: [
      ...WRITE_FLAGS,
      'id',
      'expected-version',
      'title',
      'description',
      'description-file',
      'done-means',
      'done-means-file',
      'status',
      'note',
      'note-file',
      'reason',
      'reason-file',
      'force',
      'comment',
      'comment-file',
      'ask',
      'option',
      'recommended',
      'multi',
      'file'
    ],
    positionalArgs: ['id'],
    notes: [
      ...ITEM_NOTES,
      'Use --expected-version with the Version from `orca bot item show` when acting on an item you read. If it changed, read it again and decide whether the update still applies.',
      "Needs you is one normal comment for your owner: --status needs-you --comment '<context>' --ask '<question>' --option '<choice>' --option '<choice>' [--recommended <n>], e.g. --status needs-you --comment 'The reviewer is out until Monday.' --ask 'Merge without the review?' --option 'Merge now' --option 'Wait for Monday' --recommended 2. --comment is the context, --ask the question line under it (one line under 140 characters, ending in ?), and each --option a quick-reply button under that question ('<label> | <detail>' adds a hint). One decision per --ask; several --ask in one set are fine, each with its own options, and each waits for its own answer. --multi lets your owner pick several options of that question in one reply. A Tip after the write means it posted but may be hard to read. --status needs-you with only --comment, or nothing, is fine.",
      'Your owner answers with a quick reply or in their own words, as a normal comment; it comes in your mail and moves the item to In progress. A new set of questions replaces any earlier ones still unanswered, so include an earlier question again only if it still matters.',
      "--status waiting needs --note '<what it waits on>': one line, up to 200 characters, naming what will wake you (a wait, a reminder or auto-continue), e.g. --note 'CI on #47193; a wait wakes me'; link the wait to the item with `automations create --item <n>` (or `bot item link <n> automation:<id>`). Workers you start, reviewers included, are your own work: In progress, not Waiting; starting or linking one moves it back, and comments keep it Waiting. Waiting is only for what none of your workers is doing: CI with no worker on it, a deploy, a teammate's review or reply, a usage reset. Waiting on your owner is Needs you.",
      '--comment goes with any --status and is recorded with the move, with any --file attached to it. --status done is `done`; --status canceled needs --reason, like `cancel`.',
      'Reopen your closed item with --status planned or in-progress (field changes on a closed item come only with a reopen); one your owner canceled, ask about on the item instead. --description "" clears it.'
    ]
  },
  {
    path: ['bot', 'item', 'comment'],
    hidden: true,
    summary: 'Add what your owner would want to read later to an item',
    usage: 'orca bot item comment <id> --text <text> [--file <path>]... [--json]',
    allowedFlags: [...WRITE_FLAGS, 'id', 'text', 'text-file', 'file'],
    repeatableFlags: ['file'],
    positionalArgs: ['id'],
    notes: [
      ...ITEM_NOTES,
      '--file attaches a file to the comment (repeat it): screenshots show as images your owner can open, other files (logs, PDF, HTML) as files. Up to 20 images and 10 other files, 50 MB each; one unreadable file posts nothing.',
      "Allowed in any status, closed included. Put worker results here, not in chat. You can also comment on an item you made for another bot with --for: it goes to that item's chat as your request, carrying whom your turn is for."
    ]
  },
  {
    path: ['bot', 'item', 'done'],
    hidden: true,
    summary: 'Close an item whose done-means is met',
    usage: 'orca bot item done <id> [--note <text>] [--force --reason <text>] [--json]',
    booleanFlags: ['force'],
    allowedFlags: [...WRITE_FLAGS, 'id', 'note', 'note-file', 'force', 'reason', 'reason-file'],
    positionalArgs: ['id'],
    notes: [
      ...ITEM_NOTES,
      "Refuses while an open/draft PR, live worker, or active wait is linked (refreshing linked PRs once first). Pass --force --reason '...' only when closing with open work is intentional."
    ]
  },
  {
    path: ['bot', 'item', 'cancel'],
    hidden: true,
    summary: 'Close an item that was dropped, with the reason',
    usage: 'orca bot item cancel <id> --reason <text> [--force] [--json]',
    booleanFlags: ['force'],
    allowedFlags: [...WRITE_FLAGS, 'id', 'reason', 'reason-file', 'force'],
    positionalArgs: ['id'],
    notes: [
      ...ITEM_NOTES,
      'Refuses while an open/draft PR, live worker, or active wait is linked. Pass --force (with --reason) only when dropping open work is intentional.'
    ]
  },
  {
    path: ['bot', 'item', 'link'],
    hidden: true,
    summary: 'Link workers, PRs, URLs or files to an item',
    usage: 'orca bot item link <id> <ref>... [--json]',
    allowedFlags: [...WRITE_FLAGS, 'id', 'ref'],
    repeatableFlags: ['ref'],
    positionalArgs: ['id', 'ref'],
    variadicPositional: true,
    notes: [
      ...ITEM_NOTES,
      "<ref> is dispatch:<ctx_id>, automation:<id>, pr:<owner/repo#n> (or the PR URL), a URL or a file path. Terminal handles (`term_…`, `terminal:…`) and agent session IDs (`orca_session_id:…`) are refused: hand the task to an agent already running in a terminal with `orca orchestration worker-start --terminal <handle> --item <n> --spec '...'`, which creates and links a worker. Workers started with `worker-start --item` link themselves. Items of other bots take your own workers, PRs, URLs and files too; their status stays with their bot.",
      "Linked `.html` files in the bot's folder can be opened live in the browser: rewrite the file in place to update it and keep any assets self-contained or in a subfolder; use `item comment --file` for frozen snapshots."
    ]
  },
  {
    path: ['bot', 'item', 'reassign'],
    hidden: true,
    summary: 'Reassign an open item to another bot or to your owner',
    usage:
      'orca bot item reassign <id> --to <bot:<name>|owner> [--chat <id>] [--note <text>] [--expected-version <n>] [--json]',
    allowedFlags: [...WRITE_FLAGS, 'id', 'to', 'chat', 'note', 'note-file', 'expected-version'],
    positionalArgs: ['id'],
    notes: [
      ...ITEM_NOTES,
      'Assign to another bot (--to bot:<name>, waking it) or owner (--to owner, no wake); never a worker.'
    ]
  },
  {
    path: ['bot', 'item', 'snooze'],
    hidden: true,
    summary: "Hide an open item from your owner's active lists until a time, or bring it back",
    usage:
      'orca bot item snooze <id> (--until <ISO time> | --clear) [--expected-version <n>] [--json]',
    allowedFlags: [...WRITE_FLAGS, 'id', 'until', 'clear', 'expected-version'],
    booleanFlags: ['clear'],
    positionalArgs: ['id'],
    notes: [
      ...ITEM_NOTES,
      '--until takes a time within the next year with its UTC offset, e.g. 2027-01-04T09:00:00-05:00. Only snooze when your owner wants the item put off, and tell them the time in your reply.',
      'It also replaces or clears a snooze your owner set: pass --expected-version with the Version from `orca bot item show` so you never overwrite a change you have not seen.',
      '--until is refused for Needs you items and items assigned to your owner. Setting Needs you, closing or reassigning brings the item back early.',
      'Nothing wakes you when it ends. To act then, also set a reminder: `orca automations create --once --by <ISO time> --item <n>`.'
    ]
  },
  {
    path: ['bot', 'item', 'list'],
    hidden: true,
    summary: "List a bot's items, newest change first",
    usage:
      'orca bot item list [--bot <name>] [--status <s>[,<s>]] [--all] [--chat <id>|--here] [--link <ref>] [--limit <n>] [--cursor <c>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'status',
      'all',
      'chat',
      'here',
      'link',
      'everyone',
      'limit',
      'cursor'
    ],
    booleanFlags: ['here', 'everyone'],
    notes: [
      'Open items (Needs you, In progress, Waiting, Planned) by default; --all adds closed ones; --status picks exact statuses and wins over --all.',
      '--link <ref> lists only items linking that PR, URL or file; a PR URL and pr:<owner/repo#n> match.',
      '50 a page (at most 100 with --limit); pass the printed --cursor for the next page.'
    ]
  },
  {
    path: ['bot', 'item', 'show'],
    hidden: true,
    summary: 'Show one item and its activity',
    usage: 'orca bot item show <id> [--after <eventId>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'after'],
    positionalArgs: ['id'],
    notes: ['--after e41 prints only the events after e41; each update you get names its event.']
  }
]
