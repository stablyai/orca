import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { BOT_REPLY_COMMAND_SPEC } from './bot-reply'
import { BOT_CHATS_CLOSE_COMMAND_SPEC } from './bot-chats-close'

const BOT_NOTES = ['A bot lives on the computer that runs the command, in ~/.orca/bots/<folder>.']

export const BOT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'create'],
    summary:
      'Propose a new bot to your owner as a card in your chat; it is created only when they accept',
    usage:
      'orca bot create --offer --name <name> --purpose <one sentence> [--on <saved Orca server>] [--template <id>] [--agent <agent>] [--model <id>] [--effort <level>] [--watches <text>] [--does <text>] [--reports <text>] [--worktree <selector>]... [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'name',
      'offer',
      'on',
      'purpose',
      'template',
      'agent',
      'model',
      'effort',
      'watches',
      'does',
      'reports',
      'worktree'
    ],
    repeatableFlags: ['worktree'],
    booleanFlags: ['offer'],
    notes: [
      "Run it from a bot's chat when your owner asks for a new bot, or work fits no bot `orca bot list` shows. Nothing is created until they press Create bot (or Edit it first).",
      '--on names the saved Orca server where the bot would live. Omit it to propose a bot on this chat’s computer. --environment still selects the runtime receiving the command. A remote offer requires remote creation support to accept and cannot include --worktree.',
      '--purpose becomes the first line of its SOUL.md, written before its first turn; it starts by reading and reporting only. --template takes a built-in template id (pr-review, release, support…; a wrong id lists them all) and fills --name, --purpose, --watches, --does and --reports when you leave them out.',
      "--worktree takes id:<id> or name:<workspace name>, as `orca worktree ps` shows them; the new bot's first turn takes each over. Repeat it for several. Prefer the id: a name found only on a paired server is refused if another one shares it or cannot be read.",
      '--agent: the agent the new bot runs on (claude, codex…; a wrong id lists them all). Your owner sees it on the card and can change it. Default: the agent you run on.',
      '--model and --effort propose a model id and reasoning effort for that agent.'
    ]
  },
  {
    path: ['bot', 'list'],
    summary: 'List the bots you can reach, what each is for, and the address that reaches it',
    usage: 'orca bot list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      ...BOT_NOTES,
      "What each is for is the first paragraph of its SOUL.md. `orca orchestration send --to bot:<name>` mails that bot's Chat.",
      "It also lists paired servers' bots (`--on <server>`) and, on a paired server, its connected paired computers with the bots each lets this Orca ask (`--on-client <computer>`)."
    ]
  },
  {
    path: ['bot', 'set'],
    summary: 'Set an existing bot’s default agent, model or reasoning effort, or how it works',
    usage:
      'orca bot set --bot <name> [--agent <agent>] [--model <id|default>] [--effort <level|default>] [--fallback <shared|none|agent[:model[@effort]],…>] [--json]\n  orca bot set [--bot <name>] [--code-work self|workers|default] [--questions chat|needs-you|default] [--json]\n  orca bot set --all-bots (--agent <agent> --model <id> [--effort <level>] | --model default) [--include-overrides] [--apply] [--json]\n  orca bot set --all-bots [--code-work self|workers] [--questions chat|needs-you] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'agent',
      'model',
      'effort',
      'code-work',
      'questions',
      'all-bots',
      'apply',
      'include-overrides',
      'fallback'
    ],
    booleanFlags: ['all-bots', 'apply', 'include-overrides'],
    notes: [
      'With --all-bots and --model, preview the change for followers. The first preview selects bots without their own launch. Add --include-overrides to include other bots. Repeat with --apply to save. Use --model default to restore each previous choice.',
      '--code-work is "Use worker agents" in Orca: who does repo code work, the bot itself (self) or worker agents (workers). --questions is "Track tasks and questions": where it asks its owner, only in the chat (chat) or on items in Needs you too (needs-you). default follows --all-bots again. Without --bot, a bot changes itself. The owner and teammates it is shared with change them, a bot only while it answers a message of theirs; --all-bots is the owner’s.',
      'Pass --agent, --model, --effort, --fallback, or a combination. A choice you leave out keeps its current value unless --agent switches to another agent (which clears the old agent’s model and options) or --model switches to a model that does not support the saved effort (which clears that effort).',
      'Pass --model default to reset the saved model and options back to defaults (applying any --effort passed in the same call), or --effort default to clear only the saved effort.',
      'The bot’s host validates the target agent, model, and effort before saving. Use `orca agent models --agent <agent>` to list valid model IDs.',
      'Changes the bot’s default agent, model, or reasoning effort for future chats and automations. On hosts that sync bot settings to open chats, chats using the bot’s defaults also switch on their next turn.',
      '--fallback picks what happens when the agent a bot’s chat runs on hits a usage, quota or rate limit, cannot start, ends in the middle of a turn, makes no progress for 10 minutes with no tool running and nobody asked, or finds its provider busy or unreachable. `shared` (the default) follows the shared Bot chats fallback list in Orca Settings > Agents, `none` turns it off, and an ordered, comma-separated list of up to five entries gives the bot its own list. Each entry is `agent[:model[@effort]]` with the model id `orca agent models --agent <agent>` lists, for example `claude:opus@high,claude:sonnet,codex`; no model is the agent’s default. Only a last `@` followed by an effort word splits off the effort, so a model id that holds `:` or `@` (`qwen3:8b`, `model@20250514`) still works. The same agent may appear again with another model. The chat continues on the next entry in the list; an entry that is the bot’s primary agent on its model is skipped, and an entry with no model skips that agent on any model. With none, the usual recovery, such as waiting for the reset, still applies. A sign-in refusal or a confirmed missing model can move a message the agent never received. Other errors, refusals, Orca’s own stops, a person’s Stop and an agent picked in the message that opened the turn never move the chat.'
    ]
  },
  {
    path: ['bot', 'chats'],
    summary:
      "List a bot's chats: each one's id, title, last activity, and what it was last asked and said",
    usage: 'orca bot chats [--bot <name>] [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'all'],
    notes: [
      ...BOT_NOTES,
      "Run from a bot's chat it lists that bot's own chats, this one marked; --bot lists another bot's. Each row starts with the chat's id, the only thing --chat takes; the title only helps match your owner's words.",
      'Closed chats, such as earlier Home Chats and chats Orca closed once finished or quiet, take no mail and are hidden; --all shows them too.',
      "From a group member chat (`bot-group-member-...`), `orca orchestration send --to bot:<name> --type question|handoff` to a bot on this computer goes to the other member's chat in that group. Omit --chat or give that chat's id. Orca refuses --chat new and other chats.",
      'Outside group member chats, the same command defaults to the Home Chat. Use --chat <id> for another chat or --chat new to start one titled from --subject. You can also mail your own other chats. You cannot send to the chat you are in. Answers come back to the chat you send from.',
      "A group room's chat (`bot-group-member-...`) is your seat in that room: mail to it from your own chats with your owner, not from another room's seat, shows in the room as your own request and you answer there, and from outside the room no other bot, worker or process can reach it. An automation with `--runs-in chat:<that id>` posts there on a schedule."
    ]
  },
  {
    path: ['bot', 'asks'],
    summary:
      'List your newest asks: pending, answered-delivered, answered, answered-not-delivered or cancelled:<cause>',
    usage: 'orca bot asks [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  BOT_CHATS_CLOSE_COMMAND_SPEC,
  {
    path: ['bot', 'chats', 'open'],
    summary: "Open one of a bot's chats in its tab bar, by the id `orca bot chats` prints",
    usage: 'orca bot chats open <chat-id> [--bot <name>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'focus'],
    positionalArgs: ['chat'],
    notes: [
      ...BOT_NOTES,
      "Gives a chat its tab in the bot's home again, with its history. That works for a running chat that is not shown (an Orca restart can drop its tab) and for most closed chats, such as a task chat Orca closed once its task finished. --focus also makes it the active tab in the host's Orca window.",
      'The id may carry its chat: prefix. `orca bot chats --all` lists closed chats with their ids.'
    ],
    examples: ['orca bot chats open chat:orca_session_id:2f9e... --bot ranger --focus']
  },
  {
    path: ['bot', 'new-chat'],
    hidden: true,
    summary:
      'Start a new Home Chat: the bot forgets this conversation but keeps its soul and memory',
    usage: 'orca bot new-chat [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'The old chat stays in history. Run from a bot’s Home Chat it starts that bot’s, once its owner asks.'
    ]
  },
  {
    path: ['bot', 'memory', 'forget'],
    hidden: true,
    summary: 'Take a fact out of MEMORY.md',
    usage: 'orca bot memory forget --fact <text> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'fact', 'bot'],
    notes: [
      'Pass the fact’s words, or its whole line. Every line stating it goes.',
      'Use it to remove or replace a line: one taken out of MEMORY.md any other way is put back when the turn ends.'
    ]
  },
  {
    path: ['bot', 'change'],
    hidden: true,
    summary: 'Ask an Admin for a change to your soul or memory that somebody else wants',
    usage:
      'orca bot change <soul|memory> [--old <lines>] [--new <lines>] --title <text> --why <text> [--request <id>] [--json]',
    positionalArgs: ['file'],
    allowedFlags: [...GLOBAL_FLAGS, 'file', 'old', 'new', 'title', 'why', 'request'],
    notes: [
      'Run it from the bot’s chat it was asked in. With --new alone it adds, with --old alone it removes.',
      '--old is whole lines, exactly as they stand in SOUL.md or MEMORY.md. For memory, ask line by line.',
      '--request sends a new version of a request somebody answered.'
    ],
    examples: [
      "orca bot change soul --old 'Never deploy on Fridays.' --new 'Never deploy on weekends.' --title 'no weekend deploys' --why 'Lea wants quiet weekends.'"
    ]
  },
  {
    path: ['bot', 'suggest'],
    hidden: true,
    summary: 'From a look-around run: add one next step to the owner’s Suggestions',
    usage: 'orca bot suggest --title <text> --why <text> --ask <text> [--link <url>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'title', 'why', 'ask', 'link'],
    notes: [
      'Run it from a look-around run; at most 5 a run. --ask is the exact message Start puts in the bot’s message box.'
    ]
  },
  BOT_REPLY_COMMAND_SPEC,
  {
    path: ['bot', 'connectors'],
    summary:
      'Show, per service, which tool to use, who it acts as, whether it is signed in, and where this bot is',
    rootHelp: {
      section: 'Bots',
      summary: 'Show which tool each service uses and whether it is signed in'
    },
    usage:
      'orca bot connectors [--offer <slack|linear|github|google|webhook> [--workspace <org>]] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'offer', 'workspace'],
    notes: [
      "Run it from a bot's chat. GitHub and Linear act as the bot's owner (gh, orca linear); Slack is the bot itself (orca slack). A service that isn't signed in prints the one line to tell its owner.",
      "Lists each workspace the bot is in (and each Linear workspace's teams) as refs for automations.",
      '--offer shows the owner a Connect card in this chat; when the turn answers a Slack, Linear or GitHub thread, the answer says what to tell the owner there (on Slack, a line that gets an Open in Orca link). --workspace is for GitHub orgs only (ignored for Slack and Linear). Signed out of Orca: a connector the bot has, or webhook, shows a Sign in line instead.'
    ]
  },
  {
    path: ['bot', 'import', 'sources'],
    summary: 'List the bots OpenClaw, Hermes and OpenBot keep on this computer, and their folders',
    usage: 'orca bot import sources [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Reads folder names only; it opens no config, keys or databases.']
  },
  {
    path: ['bot', 'import', 'read'],
    summary:
      "Read another app's file for an import, with anything that looks like a secret left out",
    usage: 'orca bot import read <file|folder|->',
    allowedFlags: [...GLOBAL_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'A folder lists its files and marks the ones never read. - reads what another command pipes in.',
      'Refuses key, login and chat-history files (.env, auth.json, credentials/, sessions/ and the like), and replaces each line that looks like it holds a secret.'
    ]
  },
  {
    path: ['bot', 'import', 'plan'],
    summary:
      'Show your owner your plan for bringing a bot over from another app, as a card in your chat',
    usage: 'orca bot import plan --file <plan.json> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'file'],
    notes: [
      'Run it from your chat. The file is JSON: {"app","name","again"?,"items":[{"group":"comes|changed|already|stays","what","to"?,"why"}]}.',
      'Your owner ticks what to bring and answers in this chat; write nothing before that answer.'
    ]
  },
  {
    path: ['bot', 'import', 'done'],
    summary: 'Show your owner what an import brought over, as a summary card in your chat',
    usage: 'orca bot import done --file <done.json> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'file'],
    notes: [
      'Run it from your chat. The file is JSON: {"app","name","created":[{"kind":"soul|memory|abilities|automations|tools|other","what","detail"?}],"stayed":[...],"paused":<schedules created paused>}.'
    ]
  },
  {
    path: ['bot', 'tools'],
    summary:
      "List a bot's own tools (MCP servers) and the ones it gets from your Claude Code or Codex",
    usage: 'orca bot tools [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Run from a bot’s chat it lists that bot’s tools; a tool that needs a sign-in or won’t start says so.'
    ]
  },
  {
    path: ['bot', 'tools', 'add'],
    summary: 'Give a bot a tool of its own: an MCP server by its URL or the command that starts it',
    usage: 'orca bot tools add <url|command> [--name <name>] [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'source', 'name', 'bot'],
    positionalArgs: ['source'],
    notes: [
      'Quote a command: orca bot tools add "npx -y @notionhq/notion-mcp-server". Only this bot gets it; it keeps every tool from your own setup too.',
      'A server that signs in in a browser needs `orca bot tools connect <name>` once.'
    ]
  },
  {
    path: ['bot', 'tools', 'rm'],
    summary: "Remove one of a bot's own tools",
    usage: 'orca bot tools rm <name> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'bot'],
    positionalArgs: ['name']
  },
  {
    path: ['bot', 'tools', 'connect'],
    summary: "Sign one of a bot's own tools in, in the browser",
    usage: 'orca bot tools connect <name> [--finish <address>] [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'bot', 'finish'],
    positionalArgs: ['name'],
    notes: [
      'Prints the page to open; the sign-in finishes when it is done in the browser.',
      "Signed in on another computer? Its browser ends on a page that can't load: pass that address with --finish.",
      'For a paired server’s bot (--environment), an app Orca signs in to prints its page and waits: paste the address you landed on.'
    ]
  },
  {
    path: ['bot', 'work', 'list'],
    hidden: true,
    summary: 'List the work a bot started: each worker, its state, PR link, age and source',
    usage: 'orca bot work list [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: ['Run from a bot’s chat it lists that bot’s work.']
  },
  {
    path: ['bot', 'work', 'forget'],
    hidden: true,
    summary: "Forget this conversation's work, so its next request starts a new worker",
    usage: 'orca bot work forget [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Run it from the conversation, only when its owner says to forget the work or start fresh.'
    ]
  },
  {
    path: ['bot', 'look-around', 'set'],
    hidden: true,
    summary: 'Change what a bot looks for, how often, or turn Look around on or off',
    usage:
      'orca bot look-around set [--bot <name>] [--on|--off] [--every every-4h|every-2h|twice-daily|mornings] [--weekdays-only|--every-day] [--focus <text>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'on',
      'off',
      'every',
      'weekdays-only',
      'every-day',
      'focus'
    ],
    booleanFlags: ['on', 'off', 'weekdays-only', 'every-day'],
    // Global --focus is a boolean; here it takes text, so `--focus "a b"` and `--focus ""` work.
    valueFlags: ['focus'],
    notes: [
      'Run from a bot’s chat it changes that bot; the chat shows what changed.',
      '--focus "" clears it, so the bot looks for anything waiting on its owner.'
    ]
  }
]
