import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

const TURN_OUTCOME_NOTE =
  'done includes failed and stopped turns. In --json, check for mainAgentOutcome "success" before relying on the result. A missing outcome is unknown.'
const OWNER_NOTE =
  "Off until you make an owner control key in Orca Settings on this computer. Give the key on stdin and keep it where agents cannot read it. Works only on this computer's chats."

export const AGENT_CONVERSATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'list'],
    summary: 'List agents, chats and terminals, with their Orca session IDs',
    rootHelp: {
      section: 'Agents',
      summary: 'List open agents, chats and terminals, with their Orca session IDs'
    },
    usage: 'orca agent list [--worktree <selector>] [--state <state>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'state'],
    notes: [
      "Lists agents in this Orca host's workspaces: chats and terminal agents alike, each with its `orca_session_id:` ID. A terminal agent shows no ID until it first reports to Orca.",
      'A chat keeps its ID across /clear; a terminal agent gets a new one when /clear starts a new conversation.',
      '--state keeps agents in one state: working, blocked, waiting or done. blocked and waiting both mean the agent needs a person; which one appears depends on the agent, so check both.',
      TURN_OUTCOME_NOTE,
      'To see which agent CLIs are installed and can be launched, use `orca agent installed`.',
      'Agents on other hosts are not listed here; the output names those hosts and the `--environment` that lists them.',
      'A finished terminal agent stays listed as done while asleep, even after Orca restarts, unless it was reopened and slept again before doing anything new. An agent put to sleep mid-turn is not listed. After reopening, a terminal agent reappears only once it reports to Orca (for Codex, on its next turn). `orca agent read <id>` still reads it, except a sleeping WSL agent on Windows.'
    ],
    examples: ['orca agent list --json', 'orca agent list --worktree active --state working']
  },
  {
    path: ['agent', 'show'],
    summary: 'Show where an agent is, by its Orca session ID',
    rootHelp: { section: 'Agents', summary: 'Show where an agent is open, by its Orca session ID' },
    usage: 'orca agent show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      '<id> is the `orca_session_id:` ID from `orca agent list` or Copy ID > Orca Session ID in its right-click menu.',
      TURN_OUTCOME_NOTE,
      'An agent resumed in two panes shows both; one that is closed shows none. A listed sleeping terminal agent shows its last state and where it wakes when its workspace is reopened.'
    ],
    examples: ['orca agent show orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --json']
  },
  {
    path: ['agent', 'read'],
    summary: 'Read what an agent said, by its Orca session ID',
    rootHelp: { section: 'Agents' },
    usage: 'orca agent read <id> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit'],
    positionalArgs: ['id'],
    notes: [
      "Reads the conversation, not a terminal screen: a chat's history, or a terminal agent's own transcript. The agent need not be running, and reading never starts it.",
      '--limit is the number of newest entries (default 20, at most 100).',
      'While a chat is retrying, the host can report the cause and attempt count below the working state. This appears as `retry` in `--json` and does not count toward `--limit`.',
      'The output can start with a state for the latest turn this history records: `working` means it shows an unfinished turn, so its reply may not be there yet. A terminal agent that exited mid-turn may keep reading `working`; check `orca agent show`. No state means unknown, never done. `orca agent list` and `show` report the last state known to Orca, which may differ.',
      'A terminal agent can be read while Orca knows where its transcript is: while it is open, or asleep in a workspace. On Windows, a sleeping agent that ran in WSL can be read once its tab is reopened.'
    ],
    examples: [
      'orca agent read orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --limit 10',
      'orca agent read orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --json'
    ]
  },
  {
    path: ['agent', 'send'],
    summary: 'Send a message to a chat agent, by its Orca session ID',
    rootHelp: { section: 'Agents' },
    usage: 'orca agent send <id> <text> [--now] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'now', 'retry-request'],
    booleanFlags: ['now'],
    positionalArgs: ['id', 'text'],
    notes: [
      'Sends <text> to the chat <id> names. Add `--environment <host>` for a chat on a paired host.',
      'For a connected terminal agent, find `terminalHandle` in `orca agent show <id> --json`. From another Orca terminal, run `orca orchestration send --to <handle> --subject <topic> --body <text>`. For a paired server, add `--environment <server>` to `agent show` and `--on <server>` to `orchestration send`.',
      'A busy chat queues the message. After a failed turn, the message waits behind any held messages. Older paired hosts can send it ahead of the queue. Update Orca on the host to keep that order. When available, choose Resume in Orca to continue in order. Use `--now` to send a separate recovery message or steer a running turn.',
      '"Accepted" means the chat took the message, not that the agent read or answered it. Follow it with `orca agent wait <request-id>`.',
      'If the reply is lost, rerun the exact command with `--retry-request <request-id>`: it only replays the earlier send, never sends twice, and refuses when the host no longer has its receipt. Replay is available while the host still retains the receipt (normally up to about 30 days), only on the same host and from the same caller.'
    ],
    examples: [
      'orca agent send orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 "Run the tests again" --json'
    ]
  },
  {
    path: ['agent', 'wait'],
    summary: 'Wait for the turn that took an `agent send` message to end',
    rootHelp: { section: 'Agents', summary: 'Wait for the turn that took an agent send to end' },
    usage: 'orca agent wait <request-id> [--timeout <seconds>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'request-id', 'timeout'],
    positionalArgs: ['request-id'],
    notes: [
      '<request-id> is the one `orca agent send` printed. Run it against the same host as the send (the same `--environment`).',
      "done: the turn that took the message ended, with its outcome; only success means it answered. shared: the message joined a turn another message opened. timed_out: still queued or running when --timeout ran out (default 60, at most 600). unproven: Orca can't tell which turn handled it, or the host no longer keeps the send's receipt. fenced: the chat's conversation was replaced. refused: the agent refused it before any turn.",
      'Waiting does not restart a paused queue. Open the chat in Orca and choose Resume when available, then wait again with the same request ID.',
      'Exits 0 only for done; 2 for timed_out; 1 otherwise. Read the reply with `orca agent read <id>`.'
    ],
    examples: ['orca agent wait 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --timeout 300 --json']
  },
  {
    path: ['permission', 'list'],
    summary: 'List the permission requests chats are waiting on (owner only)',
    rootHelp: { section: 'Agents' },
    usage: 'orca permission list [--json] < key',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      OWNER_NOTE,
      'Lists each request with its ID, chat, workspace, tool and input. Chats only, not terminal agents.'
    ],
    examples: ['orca permission list < key']
  },
  {
    path: ['permission', 'allow'],
    summary: 'Allow one permission request once (owner only)',
    rootHelp: { section: 'Agents' },
    usage: 'orca permission allow <id> [--json] < key',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      OWNER_NOTE,
      '<id> is from `orca permission list`; an answered or changed request is refused. Some requests can only be allowed by a person in Orca.'
    ],
    examples: ['orca permission allow perm_3f9c2a7b51d04e8a9c6b1d2e4f5a6b7c < key']
  },
  {
    path: ['permission', 'deny'],
    summary: 'Deny one permission request (owner only)',
    rootHelp: { section: 'Agents' },
    usage: 'orca permission deny <id> [--json] < key',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      OWNER_NOTE,
      '<id> is from `orca permission list`; an answered or changed request is refused.'
    ],
    examples: ['orca permission deny perm_3f9c2a7b51d04e8a9c6b1d2e4f5a6b7c < key']
  }
]
