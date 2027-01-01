import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import {
  AGENT_MAIL_QUOTING_RULE,
  ORCHESTRATION_STATUS_RULE
} from '#shared/orchestration/mailbox/agent-status-rule'
import type { CommandSpec } from '../discovery/command-spec'
import { ORCHESTRATION_SEND_FLAGS } from './orchestration-send-flags'

export const ORCHESTRATION_SEND_COMMAND_SPEC: CommandSpec = {
  path: ['orchestration', 'send'],
  summary: 'Send an inter-agent message',
  rootHelp: {
    section: 'Orchestration',
    order: -2,
    summary: 'Ask, hand off or escalate to another agent (wakes it)'
  },
  usage:
    'orca orchestration send --subject <text> [--to <run:id|dispatch:id|bot:name|legacy_handle>] [--interrupt | --delivery <queue|immediate>] [--for <message_id>] [--chat <id|new>] [--item <n>] [--file <path>]... [--on <server> | --on-client <computer>] [--run <run_id>] [--from <handle>] [--body <text> | --body-file <path|->] [--type <type>] [--priority <level>] [--thread-id <id>] [--payload <json>] [--task-id <id>] [--dispatch-id <id>] [--outcome <succeeded|failed>] [--files-modified <csv>] [--report-path <path>] [--phase <text>] [--retry-request <id>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, ...ORCHESTRATION_SEND_FLAGS],
  identityFlagRoles: { from: 'caller' },
  repeatableFlags: ['file'],
  notes: [
    ORCHESTRATION_STATUS_RULE,
    'To answer a worker question, use orchestration reply --id <msg_id> --body <text> with the same Orca CLI executable.',
    'Group addresses (@all, @idle, @codex, ...) reach the live Dispatches of your own Run; a sender in no Run must use run:<id> or dispatch:<id>. @worktree:<id> names one workspace.',
    'Run groups exclude their owning coordinator; send to run:<id> to raise something with yours. Nested coordinators receive group mail in their child Run mailbox; @worktree:<id> includes workspace coordinators. On Windows PowerShell, quote group addresses such as --to "@all" or --to "@worktree:<id>".',
    "--to bot:<name> (or bot:<id>) mails another bot on this computer with --type handoff (it takes over and replies by mail), --type question (it answers you by mail) or --type status; between sibling chats of the same bot, --type handover delivers a one-way visible turn directly into the target chat with no reply loop. Outside group member chats, a bot's status to a bot on this computer (another bot or its own other chat) is recorded on an item instead of delivered, so it wakes no one: the item --item names, else the one linking your worker, else the item request that woke your turn, else your chat's one open item; it is refused, with nothing sent, while the other bot waits on your answer (24 hours after its question or handoff to you, unless the item it is about is closed), so you answer with orchestration reply --id <msg>, which wakes it. A question or handoff can take more than one reply (an acceptance, then the result), and each wakes the asker (an older Orca still delivers it as mail, and the receipt says Sent); `orca bot list` prints each command. It carries whom your turn is for, and the bot takes it whoever that is: every bot runs as your owner.",
    'One-way same-bot handover (`--type handover`): from one of a bot’s own chats, pass `--to bot:<same-bot> [--chat <id|new>]` or `--to orca_session_id:<id>` (strip the `chat:` prefix printed by `orca bot chats`) to deliver a visible turn into that sibling chat so it continues directly with the person for that chat (owner or that chat’s teammate), with no reply back to the sending chat (delivery receipt only). Add `--item <n>` (allowed alongside `--chat <id|new>`) to transfer open item ownership to the receiving chat once the target confirms accepting the turn (if `queued` or `pending`, ownership stays unchanged; if `itemTransferUncertain`, check `orca bot item show <n>` without resending or blindly reassigning). Cross-bot targets, self-handover, closed chats, group member chats, workers, and `--on`/`--on-client` are refused.',
    "From a group member chat (bot-group-member-...), mail to a bot on this computer must go to another member. Questions, handoffs and status updates stay in that group, even with --item. Omit --chat or give the other member's chat id in that group. Orca refuses --chat new and other chats.",
    'Outside group member chats, --to bot:<name> defaults to the Home Chat, whoever your turn is for. Use --chat <id> (from `orca bot chats`) to choose another chat, or --chat new to start one for a handoff or question, titled from --subject. You can also mail your own bot, except the chat you send from.',
    "Outside group member chats, --item <n> with --to bot:<name> (yours too) goes to the chat that owns the item, or to the Home Chat if that chat is gone. --file <path> (repeat it) sends files with it (not with a bot's --type status, which refuses --file), copied to that bot's computer. With --to dispatch:<id> of a worker that has finished, --item <n> starts its follow-up for that item, as worker-start --item does, so its report names the item.",
    "worker_done is an exact-Dispatch signal and cannot target groups; omit --to to use the Dispatch's Run mailbox. worker_done requires --outcome succeeded or --outcome failed. failed means only that the worker could not finish (e.g. no access to the repo); finished work is succeeded even when results are bad (e.g. tests found bugs), with the problems listed in the body.",
    'From a worker, an omitted recipient defaults to its coordinator, also after it finished; mail sent after finishing, worker_done included, leaves the finished task unchanged.',
    'Use --to dispatch:<id> for attempt-specific coordinator guidance; Orca durably relays it to a connected worker server.',
    'With --to dispatch:<id> (not --on, --on-client, or lifecycle --type values, which refuse --for), --for <message id> links the worker to a question you took and are directing it to answer (both follow-ups to a finished worker and mail to a running one). A valid dispatch send still goes through if the question cannot be linked; the receipt says why.',
    "Add --interrupt to stop a busy worker's current turn so the message is its next input; if that worker can't be interrupted it arrives as normal mail, and the receipt says which.",
    'Add --delivery immediate (default: queue) to refuse busy, held, or settled local workers immediately instead of queuing behind an active turn or starting a follow-up.',
    'A worker_done with the active task/dispatch IDs completes that task only from the dispatched pane. When stable pane identity is unavailable, the sender handle must exactly match the dispatch assignee; injected preambles include the correct --from value.',
    'Prefer --task-id/--dispatch-id/etc. over raw --payload JSON in worker commands; PowerShell strips JSON quotes easily.',
    AGENT_MAIL_QUOTING_RULE,
    'For a long or multi-line body, write it to a file and pass --body-file <path> (or - for stdin); the CLI reads it on this computer, so no shell quoting applies. Write it with your file tool, not a heredoc, and leave it unchanged until the send has succeeded.',
    '--on <server> mails a terminal, chat agent or bot on a paired server (--to term_…, orca_session_id:… or bot:<name>). Your own Orca carries it, and replies come back to your own check. From an agent, --environment runs the command on that server and delivers no mail.',
    "--on-client <computer> mails a bot on a computer paired to this Orca (--to bot:<id>), as `orca bot list` or its mention in your chat names it; its reply comes back to your own check. Until that computer's owner turns on always-allow (Settings → Bots → Messages from other computers there), each send asks the owner. The send fails at once if Orca cannot identify that computer."
  ]
}
