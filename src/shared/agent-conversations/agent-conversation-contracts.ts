import type {
  AgentStatusState,
  AgentWorkingMode
} from '../agent-status/contracts/agent-status-types'
import type { RuntimeListingHostScope } from '../execution-host/runtime-listing-host-scope'

export type AgentConversationKind = 'chat' | 'terminal'

/** One open agent, chat or terminal, as `orca agent list` shows it. */
export type AgentConversationRow = {
  /** The conversation's Orca session ID (a chat's /clear root); null for a terminal agent the
   *  host has not named yet, which no command can address by ID. */
  orcaSessionId: string | null
  kind: AgentConversationKind
  agent: string | null
  state: AgentStatusState
  /** The lead agent's state, even when background work keeps the combined state working. */
  mainAgentState?: AgentStatusState
  /** The host's working mode, when known. */
  workingMode?: AgentWorkingMode
  worktreeId: string
  workspace: string
  /** The workspace's project, so two workspaces on one branch name tell apart. */
  repo?: string
  hostId?: string
  paneKey: string
  /** A terminal agent's handle, only while its terminal is live; old hosts omit it. */
  terminalHandle?: string
  title: string | null
  lastAssistantMessage: string | null
  updatedAt: number
}

export type AgentListResult = {
  agents: AgentConversationRow[]
  truncated: boolean
  /** The hosts this listing covered and those it did not; absent from hosts that predate it. */
  hostScope?: RuntimeListingHostScope
}

export type AgentShowResult = {
  orcaSessionId: string
  kind: AgentConversationKind
  /** Open places, each with the same title and last reply as its `list` row. */
  places: AgentConversationRow[]
}

export type AgentReadTool = { name: string; state?: string }

/** Every entry may say `shortened`: its text was too large to return whole, and the rest is
 *  missing; the agent's own history keeps it whole.
 *  `unreadable`: it stands in for a transcript record longer than one read's scan window, which no
 *  view shows.
 *  `id`, `observedAt`: chat entries only; absent from terminal entries and older hosts. */
export type AgentReadEntry = AgentReadEntryBody & {
  shortened?: true
  unreadable?: true
  /** Opaque; the same across reads and revisions. Rarely, a reply still streaming is replaced on
   *  completion by an entry with a new one; `/compact`, a rewind or a re-import may change it. */
  id?: string
  /** Epoch ms when the host first saw the entry, not its last change; for a sent message, when it
   *  was last placed in the conversation, such as at its handover or rejection. Imported history
   *  can carry the message's original time. */
  observedAt?: number
}

type AgentReadEntryBody =
  /** `tools`: the tool calls a transcript message made, folded into its one entry. */
  | { kind: 'message'; role: string; text: string; tools?: AgentReadTool[] }
  | ({ kind: 'tool' } & AgentReadTool)
  | { kind: 'approval' | 'question'; text: string; pending: boolean }
  | { kind: 'error'; text: string }

export type AgentReadResult = {
  orcaSessionId: string
  kind: AgentConversationKind
  agent: string | null
  /** `chat`: the chat's own history; `transcript`: the terminal agent's transcript file. */
  source: 'chat' | 'transcript'
  /** The latest turn as this read's own history records it: `working`, an unfinished turn;
   *  `done`, an ended turn whose reply is in `entries`. Absent means unknown, never done. Live
   *  `agent list`/`show` may differ. A terminal agent that exited mid-turn may keep reading
   *  `working`; check `orca agent show`. */
  state?: AgentStatusState
  entries: AgentReadEntry[]
  /** Conversation content was omitted or an entry was shortened. Kept for older CLIs; use
   *  `nextCursor` and each entry's `shortened`. */
  limited: boolean
  /** Reads the next older page ("next" means older) when passed back as `cursor`; null when no
   *  older page can be read. Absent only from hosts that can't page. */
  nextCursor?: string | null
  /** The page ended at a chat's `/clear`: the next older page (if `nextCursor` is set) is the
   *  earlier conversation, or (if null) an earlier conversation exists that can't be read. */
  clearedBefore?: true
}

export const AGENT_READ_DEFAULT_LIMIT = 20
export const AGENT_READ_MAX_LIMIT = 100

/** Codes `orca agent` refusals carry in `--json`; the message says what to do. */
export const AGENT_CONVERSATION_REFUSAL_CODES = {
  unknown: 'agent_unknown',
  providerId: 'agent_provider_id',
  terminalHandle: 'agent_terminal_handle',
  invalidId: 'agent_invalid_id',
  unavailable: 'agent_unavailable',
  noTranscript: 'agent_no_transcript',
  terminalUnsupported: 'agent_terminal_unsupported',
  sendUnkeyed: 'agent_send_unkeyed',
  /** The cursor was valid but no longer fits the agent's history: read again without it. */
  cursorStale: 'agent_cursor_stale',
  /** The cursor was never valid for this agent: malformed, unknown version, or another agent's. */
  cursorInvalid: 'agent_cursor_invalid'
} as const

export const AGENT_WAIT_DEFAULT_MS = 60_000
export const AGENT_WAIT_MAX_MS = 600_000

/** Admission only: `queued` holds the message as a card behind the running turn; `submitted`
 *  handed it to the agent. Neither says the agent received or answered it. */
export type AgentSendDelivery = 'admitted_queued' | 'admitted_submitted'

/** What `agent wait` judges, kept by the host under the send's request ID. Version 1 is chats only;
 *  terminals get their own `kind`. */
export type AgentSendReceipt = {
  v: 1
  kind: 'chat'
  orcaSessionId: string
  requestId: string
  delivery: AgentSendDelivery
  chat: AgentSendChatTarget
}

/** The exact chat that accepted the message: never a later /clear successor or a fork. */
export type AgentSendChatTarget = {
  sessionId: string
  /** The chat's own operation ID, which is also the message's (or its card's) ID. */
  operationId: string
  fingerprint: string
  /** The command receipt's hash, which also covers delivery controls. */
  commandFingerprint?: string
  /** The conversation context the message entered; a replaced context fences the wait. */
  epoch: string
  fence: number
}

export type AgentSendResult =
  | { status: 'accepted'; receipt: AgentSendReceipt }
  /** The chat refused it before admission; nothing was sent. */
  | { status: 'refused'; code: string; message: string }

/** Only `done` says the turn that took this message ended, and only `success` that it answered. */
export type AgentWaitResult = { orcaSessionId?: string; requestId: string } & AgentWaitVerdict

export type AgentWaitVerdict =
  | {
      status: 'done'
      /** `shared`: the message joined a turn another message opened; its answer is not only this one's. */
      turn: 'own' | 'shared'
      outcome: 'success' | 'failure' | 'cancellation'
    }
  | { status: 'unproven'; reason: string }
  | {
      status: 'timed_out'
      stage: 'queued' | 'submitted' | 'turn_running'
      blockedOn?: 'question' | 'permission'
    }
  | { status: 'fenced'; reason: string }
  | { status: 'refused'; reason: string; message?: string }
