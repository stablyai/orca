import type { AgentSessionTurnRetryActivity } from '../agent-session/agent-session-turn-activity-wire'
import type {
  AgentStatusState,
  AgentWorkingMode
} from '../agent-status/contracts/agent-status-types'
import type { AgentTurnOutcome } from '../agent-status/lifecycle/agent-turn-outcome'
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
  /** How the lead turn ended. Older hosts and turns without a known outcome omit it. */
  mainAgentOutcome?: AgentTurnOutcome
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

/** Every entry may say `shortened`: its text was cut to fit one reply; the app keeps it whole. */
export type AgentReadEntry = AgentReadEntryBody & { shortened?: true }

type AgentReadEntryBody =
  /** `tools`: the tool calls a transcript message made, folded into its one entry. */
  | { kind: 'message'; role: string; text: string; tools?: AgentReadTool[] }
  | ({ kind: 'tool' } & AgentReadTool)
  | { kind: 'approval' | 'question'; text: string; pending: boolean }
  | { kind: 'error'; text: string }

/** Only structured retry facts cross this boundary. Provider diagnostics can contain private text. */
export type AgentReadRetry = Pick<
  AgentSessionTurnRetryActivity,
  'kind' | 'attempt' | 'maxAttempts' | 'httpStatus' | 'reason' | 'retryAt'
>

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
  /** Live retry of the chat turn this page shows as working. Older hosts omit it. */
  retry?: AgentReadRetry
  entries: AgentReadEntry[]
  /** Conversation content was omitted or an entry was shortened. */
  limited: boolean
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
  continuationNoWorkspace: 'agent_continuation_no_workspace',
  continuationCrossHost: 'agent_continuation_cross_host',
  continuationChat: 'agent_continuation_chat_unsupported'
} as const

/** Desktop's Hand Off to Agent prompt for one terminal agent conversation, built by its host. */
export type AgentContinuationResult = {
  orcaSessionId: string
  agent: string
  transcriptPath: string
  /** The workspace of the terminal a handle source names; else of the status row showing the
   *  conversation, else of the record that named the transcript; absent when none says. */
  worktreeId?: string
  prompt: string
}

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
