import type { AgentJournalMcpApp } from '../../native-chat/mcp-apps/native-chat-mcp-app'
import type { AgentJournalBotMessageFields } from './agent-journal-bot-message-fields'
import type { AgentJournalTypedBy } from './agent-journal-typed-by'
import type { AgentJournalStatusItemFields } from './agent-journal-status-item-fields'
import type {
  AgentJournalApprovalMatchedAskRule,
  AgentJournalApprovalSubject
} from './agent-session-journal-approval-subject'
import type { AgentJournalCursor, AgentJournalItemIdentity } from './agent-session-journal-identity'
import type { AgentJournalTurnScope } from './agent-session-journal-turn-scope'
import type { AgentJournalTurnLifecycle } from './agent-journal-turn-lifecycle'
// Persist/republish plain JSON only. Append-only rows are upcast on read, never rewritten;
// unreadable versions/kinds must refuse writes rather than be skipped or compacted away.

import type { UnreadAgentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentSessionFailureRowWords } from '../failures/agent-session-failure-words'
import type { AgentSessionQuestionAnswer } from '../requests/prompts/agent-session-question-answer'
import type { NativeChatToolMetadata } from '../../native-chat/tools/native-chat-tool-identity'
import type {
  NativeChatBlock,
  NativeChatEditPatch,
  NativeChatRole
} from '../../native-chat/native-chat-types'
import type { AgentMessageSource } from './agent-session-message-source'
import type { AgentSessionExecutionOptions } from '../options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionTargetSelection } from '../requests/structured-agent-session-send-mutation'
import type { AgentJournalOrcaCardItem } from '../../agent-journal-orca-card-items'
export type { AgentJournalAgentStartItem } from '../../agent-journal-orca-card-items'

/** Bump only alongside a read-time upcaster in `journal-row-schema.ts`. */
/** v3 introduced turn items; other rows stay v2. The first v3 row stops older hosts writing (read-only on released builds, failed load here) rather than allowing truncation. */
export const AGENT_SESSION_JOURNAL_SCHEMA_VERSION = 4
const AGENT_SESSION_JOURNAL_TURN_ITEM_SCHEMA_VERSION = 3
/** v4 queue rows make older builds keep the chat read-only; other rows retain their own version. */
export const AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION = 4
const AGENT_SESSION_JOURNAL_PRE_TURN_SCHEMA_VERSION = 2

export function journalRowSchemaVersion(bodies: readonly { kind: string }[]): number {
  return bodies.some((body) => body.kind === 'turn')
    ? AGENT_SESSION_JOURNAL_TURN_ITEM_SCHEMA_VERSION
    : AGENT_SESSION_JOURNAL_PRE_TURN_SCHEMA_VERSION
}

// ─── Bounded payloads ───────────────────────────────────────────────────────

/** A tool output or diff body. A row keeps the whole value (`truncated: false`). `truncated: true`
 *  marks a head: the copy sent to a client (fetch the whole item with `agentSession.item`), a
 *  call still running, or a row an older build saved, whose remainder is gone. */
export type AgentJournalBoundedPayload = {
  head: string
  /** Byte length of the ORIGINAL payload, not of `head`. */
  byteLength: number
  /** sha256 of the original payload, for identification only. */
  digest: string
  truncated: boolean
}

// ─── Render-model items ─────────────────────────────────────────────────────

/** How a user message reached the provider when it was not an ordinary turn
 *  input. Persisted and open for growth: a reader that cannot place a value
 *  renders an ordinary message. */
export const AGENT_JOURNAL_MESSAGE_SEND_MODES = ['goal'] as const
export type AgentJournalMessageSendMode = (typeof AGENT_JOURNAL_MESSAGE_SEND_MODES)[number]

/** Unknown persisted message states read as completed. */
export const AGENT_JOURNAL_MESSAGE_STATES = ['running', 'completed'] as const
export type AgentJournalMessageState = (typeof AGENT_JOURNAL_MESSAGE_STATES)[number]

export type AgentJournalSkillRef = { name: string; path: string }

export type AgentJournalMessageItem = {
  kind: 'message'
  role: NativeChatRole
  blocks: NativeChatBlock[]
  /** Absent ⇒ an ordinary turn input. `goal` ⇒ the text was set as the thread
   *  goal's objective, and the provider pursues it without a turn of its own. */
  sentAs?: AgentJournalMessageSendMode
  /** Present on a conversation command the user sent, such as `/compact`. The text is what the
   *  user typed; this names the command and its instructions so no reader parses it. Open like
   *  `sentAs`. `idle`: Orca sent it itself to compact an idle chat. */
  command?: { name: string; instructions?: string; idle?: true }
  /** The skills the user picked from the menu for this message, by the file the agent selects
   *  each by. The text still carries each `$name`; agents that select by name ignore this. */
  skills?: AgentJournalSkillRef[]
  /** Present on a message another agent sent through Orca; absent, the person's. Host-written,
   *  outside every fingerprint, never sent to the provider. */
  from?: AgentMessageSource
  /** Where a sent message was typed, from its transport; host-written like `from`. */
  typedBy?: AgentJournalTypedBy
  /** The [start, end) spans of `messageWords`, in ascending order, that quote text no one sent as
   *  this chat's request (room history, a thread, an event), so an agent that runs a `/name`
   *  anywhere in a prompt is kept from running theirs. Host-written like `from`. */
  quoted?: readonly (readonly [number, number])[]
  /** Reasoning rows, and `completed` on a reply whose agent said its text ended. Absence means
   *  unknown, never live. observedAt marks the start. */
  state?: AgentJournalMessageState
  /** Host-observed message/turn/stream end; absent for history or crash recovery without a live end, so no duration is claimed. */
  completedAt?: number
} & AgentJournalBotMessageFields

/** A message on its way to the agent, never stored. `beside`: the same message with its worker mail
 *  as one line each in `blocks`, for an agent that takes the mail apart from the words. `text` is
 *  the workers' words, `orca` what Orca wrote around them. */
export type OutgoingAgentMessage = AgentJournalMessageItem & {
  /** Changed standing instructions and the full message without those instructions. */
  standing?: { text?: string; rules?: string; blocks: NativeChatBlock[] }
  beside?: {
    /** Short mail lines, also omitting any standing instructions sent separately. */
    blocks: NativeChatBlock[]
    mail: { id: string; text: string; orca: string }
  }
}

export type AgentJournalToolCallState = 'running' | 'completed' | 'failed'

/** How a call that did not finish on its own ended, finer than its `failed` state. Persisted and
 *  open for growth: a reader that cannot place a value reads `state`. `unverifiable` is a call its
 *  session's end closed when nothing proved that end, so a later proof naming its owner finds it
 *  and revises it to `interrupted`, as it does the turn. */
const AGENT_JOURNAL_TOOL_CALL_ENDINGS = ['interrupted', 'unverifiable'] as const
export type AgentJournalToolCallEnding = (typeof AGENT_JOURNAL_TOOL_CALL_ENDINGS)[number]

export type AgentJournalToolCallItem = NativeChatToolMetadata & {
  kind: 'tool-call'
  name: string
  input: unknown
  /** Provider-supplied identity within this item stream; optional for mixed-version peers. */
  callId?: string
  /** A helper's call ID can recur. Null marks a live completion with no known turn. */
  codexHelperTurnId?: string | null
  /** A completed history entry carried a running preview because its final output was absent. */
  codexHelperPreview?: true
  /** A snapshot can precede the helper's full history. */
  codexHelperSnapshot?: true
  /** Earlier unanswered calls with this ID at import. Zero distinguishes a known first call from an older transcript. */
  dshPrecedingCalls?: number
  state: AgentJournalToolCallState
  /** Only beside `state: 'failed'`, which builds that predate it read as they always did. Read
   *  both through `agentJournalToolCallLifecycle`. */
  endedAs?: AgentJournalToolCallEnding
  /** Host clock when a live or history catch-up write ended a saved running call; observedAt stays
   *  its start. Absent for a call already settled when first written. */
  completedAt?: number
  output?: AgentJournalBoundedPayload
  /** Saved edges omit or change the pull request URLs from the original result. */
  incompletePrEvidence?: true
  verifiedPushEdges?: true
  /** The MCP App this call rendered, captured once it completed. */
  mcpApp?: AgentJournalMcpApp
  /** The hunks an edit tool's result resolved against the real file. */
  editPatch?: NativeChatEditPatch
}

export type AgentJournalDiffItem = {
  kind: 'diff'
  path: string
  /** Every changed file when `path` is a count ("2 files"); absent from older hosts. */
  paths?: string[]
  patch: AgentJournalBoundedPayload
}

const AGENT_JOURNAL_RESOLUTION_STATES = ['pending', 'resolved', 'cancelled'] as const
type AgentJournalResolutionState = (typeof AGENT_JOURNAL_RESOLUTION_STATES)[number]

/** Durable resolution uses compare-and-set so competing clients cannot invoke the provider callback twice. */
export type AgentJournalResolution = {
  state: AgentJournalResolutionState
  /** Option id the winner picked; null while pending or cancelled. For a question, the answer in the
   *  packed form older clients read; `answers` is the same answer structured. */
  selectedOptionId: string | null
  /** Question answers. Absent on approvals and on rows written before hosts recorded it. */
  answers?: AgentSessionQuestionAnswer[]
  /** The person's words sent with a decline, which reached the agent as its reason. */
  feedback?: string
  /** Opaque client identity of the resolver, for "answered on <device>". */
  resolvedBy: string | null
  /** Read-time device description; never written back into the journal. */
  resolvedByDevice?: { kind: 'current' } | { kind: 'named'; name: string }
  resolvedAt: number | null
  /** Why a cancelled prompt went unanswered. Absent on rows written before hosts recorded it. */
  cancelCause?: AgentJournalPromptCancelCause
  /** Orca handed a question's answer to the agent's input. Absent while that is unknown: before the
   *  handoff, when it failed, and on rows written before hosts recorded it. A write that fails after
   *  the handoff, in a relay or a later broken pipe, does not clear it. */
  delivered?: true
}

/** dismissed: the person cancelled the card. aborted: the agent's side ended the request, and
 *  Orca cannot tell whether the agent withdrew it, a Stop ended its turn, or the agent ended.
 *  turnEnded / agentEnded: the asking turn or agent run ended first. restarted: a relaunch
 *  swept it from the previous run. superseded: newer prompts pushed it past the pending cap. */
export type AgentJournalPromptCancelCause =
  | 'dismissed'
  | 'aborted'
  | 'turnEnded'
  | 'agentEnded'
  | 'restarted'
  | 'superseded'

export const AGENT_JOURNAL_PROMPT_INTENTS = [
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always'
] as const
/** What choosing an approval option means, set by the provider adapter that knows its own options. */
export type AgentJournalPromptIntent = (typeof AGENT_JOURNAL_PROMPT_INTENTS)[number]

export function isAgentJournalPromptIntent(value: unknown): value is AgentJournalPromptIntent {
  return AGENT_JOURNAL_PROMPT_INTENTS.some((intent) => intent === value)
}

export type AgentJournalPromptOption = {
  id: string
  label: string
  description?: string
  /** A block the user compares before choosing (a mockup or snippet), shown as plain monospace text. */
  preview?: string
  /** Approvals only; absent when the option neither grants nor refuses this one call (a stop). */
  intent?: AgentJournalPromptIntent
  /** Set by the provider adapter when an `allow_always` option persists for this session only,
   *  never as a standing rule. */
  sessionOnly?: true
}

export type AgentJournalFreeTextInput = {
  allowEmpty?: boolean
  multiline?: boolean
  initialValue?: string
  placeholder?: string
  /** The agent checks the text against a type (a number, a date), so no file lines may join it. */
  typedValue?: true
}

export type AgentJournalQuestion = {
  id: string
  question: string
  header?: string
  multiSelect: boolean
  options: AgentJournalPromptOption[]
  /** Present when the provider accepts an answer outside the offered options. */
  freeTextQuestionId?: string
  freeTextInput?: AgentJournalFreeTextInput
  /** The provider takes a reply that leaves this question unanswered. Absent from older hosts, whose
   *  questions must all be answered. */
  skippable?: true
}

export type {
  AgentJournalApprovalSubject,
  AgentJournalUrlApprovalSubject,
  AgentJournalUnknownKind
} from './agent-session-journal-approval-subject'

export type AgentJournalApprovalItem = {
  kind: 'approval'
  title: string
  displayName?: string
  /** The tool being asked about, when the provider names one; readers fall back to the title. */
  toolName?: string
  /** Explicit operation takes precedence over command-like filenames. */
  isCommand?: boolean
  description?: string
  decisionReason?: string
  blockedPath?: string
  matchedAskRule?: AgentJournalApprovalMatchedAskRule
  subject?: AgentJournalApprovalSubject
  personOnly?: true
  /** Its decline (the `reject_once` option) also carries the person's words to the agent. */
  declineFeedback?: true
  /** The provider asked about a command and did not say which: `detail` is at most its reason. */
  withoutCommand?: true
  detail: string | null
  options: AgentJournalPromptOption[]
  resolution: AgentJournalResolution
}

export type AgentJournalQuestionItem = {
  kind: 'question'
  question: string
  options: AgentJournalPromptOption[]
  questions?: AgentJournalQuestion[]
  /** Present when the provider accepts an answer outside the offered options. */
  freeTextQuestionId?: string
  freeTextInput?: AgentJournalFreeTextInput
  resolution: AgentJournalResolution
}

export type {
  AgentJournalTurnLifecycle,
  AgentJournalTurnLifecycleState
} from './agent-journal-turn-lifecycle'

/** Provider thread-goal lifecycle. Open like other persisted vocabularies: a
 *  status a newer provider reports must not turn a row malformed. */
export const AGENT_JOURNAL_THREAD_GOAL_STATUSES = [
  'active',
  'paused',
  'blocked',
  'usageLimited',
  'budgetLimited',
  'complete'
] as const
export type AgentJournalThreadGoalStatus = (typeof AGENT_JOURNAL_THREAD_GOAL_STATUSES)[number]

/** The provider's goal as last journaled. Timestamps are epoch ms on the
 *  provider's clock; counters are as of `updatedAt`. */
export type AgentJournalThreadGoal = {
  objective: string
  status: AgentJournalThreadGoalStatus
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  createdAt: number
  updatedAt: number
}

/** A goal transition in typed form, so readers never parse a bounded frame head. */
export type AgentJournalThreadGoalState =
  | { state: 'set'; goal: AgentJournalThreadGoal }
  | { state: 'cleared' }

/** A status row that reports no failure; its text is its writer's own. */
export type AgentJournalPlainStatusItem = AgentJournalStatusItemFields & {
  text: string
  failure?: undefined
}

export type AgentJournalStatusItem =
  | AgentJournalPlainStatusItem
  | (AgentJournalStatusItemFields &
      /** A row that reports a failure: what failed, typed, beside the sentence older clients print,
       *  both from `agentSessionFailureWords`. Absent on rows from older hosts. */
      AgentSessionFailureRowWords)

/** The durable record of one root turn. `running` exposes cancellation while
 *  the provider can still accept it; the item is revised to a terminal state,
 *  never tombstoned, so the endpoints survive. Timestamps are the execution
 *  host's clock at provider-event receipt; `durationMs` is the provider's own
 *  measurement. `unverifiable` carries no end: the host lost the child without
 *  observing its exit. `outcome` is the provider's separate verdict and is
 *  absent whenever nothing told the host one. */
export type AgentJournalTurnItem = { kind: 'turn' } & AgentJournalTurnLifecycle

export type AgentJournalItemBody =
  | AgentJournalOrcaCardItem
  | AgentJournalMessageItem
  | AgentJournalToolCallItem
  | AgentJournalDiffItem
  | AgentJournalApprovalItem
  | AgentJournalQuestionItem
  | AgentJournalStatusItem
  | AgentJournalTurnItem

/** Agent work, versus a backgrounded shell or command task. Classified once by
 *  the producer, which holds the provider vocabulary, so no reader re-derives it. */
type AgentJournalProducerKind = 'agent' | 'background'

/** Repeat producer identity on every row so backwards scans stopping at the turn need no start-row lookup. Absence positively identifies the session root, never unknown; subagents share its journal. */
export type AgentJournalProducerLinkage = {
  /** The producing subagent's canonical id. Absent ⇒ the session's own agent. */
  agentId?: string
  /** The producing agent's own parent. Absent ⇒ its parent is the session root. */
  parentAgentId?: string
  /** The provider tool call that started this run, which producers and subagent views use only as an optional lookup hint, never as agent identity. */
  providerParentRef?: string
  producerKind?: AgentJournalProducerKind
  /** Which run of the agent, when past the first. Identity answers "which agent";
   *  this answers "which run of it", and is deliberately not part of the identity. */
  attempt?: number
}

export const AGENT_JOURNAL_THREAD_SCOPE: AgentJournalTurnScope = { kind: 'thread' }

/** Who produced a row and which turn it belongs to: what every item write states. */
export type AgentJournalRowAttribution = AgentJournalProducerLinkage & {
  turnScope: AgentJournalTurnScope
}

export type AgentJournalPosition = {
  sequence: number
  index: number
}

/** Order by sequence; provider observedAt can precede earlier sequences after crash recovery. */
export type AgentJournalRenderItem = AgentJournalProducerLinkage & {
  itemId: string
  revision: number
  body: AgentJournalItemBody
  sequence: number
  /** Place among the writes of the row at `sequence`, which one lifecycle batch
   *  shares across every item it creates. Absent ⇒ 0, and on a host that predates it. */
  sequenceIndex?: number
  observedAt: number
  /** Set when the row was appended by crash reconciliation rather than live. */
  recovered?: true
  /** When crash reconciliation wrote this revision; present exactly when `recovered` is. */
  recoveredAt?: number
  /** Absent only from a host that predates it. */
  turnScope?: AgentJournalTurnScope
  /** Set on the copy sent to a client when text in it was shortened to fit; never saved. The whole
   *  item comes from `agentSession.item`. A cut tool output or diff also says so in `truncated`. */
  shortened?: true
}

// ─── Submissions ────────────────────────────────────────────────────────────

/** The turn a send was answered into: its record's item id, and how the send joined it. `start`:
 *  the provider answered the send's start request with that turn; `steer`: Orca steered it into
 *  that running turn. Known limit: a start the provider silently folds into a running turn reads
 *  as `start`, including into a turn no user entry opened. A newer host may name another way,
 *  which a reader leaves unclaimed. */
export type AgentJournalAnsweredTurn = { turnItemId: string; via: AgentJournalTurnJoin }
export type AgentJournalTurnJoin = 'start' | 'steer'
/** The same, as a writer names it: the turn record's identity, keyed when the row is written. */
export type AgentJournalAnsweredTurnIdentity = {
  turn: AgentJournalItemIdentity
  via: AgentJournalTurnJoin
}

const AGENT_JOURNAL_DISPATCH_STATES = ['pending', 'accepted', 'rejected', 'unknown'] as const
export type AgentJournalDispatchState = (typeof AGENT_JOURNAL_DISPATCH_STATES)[number]

/** Why a person's steer went unanswered: a Stop, or the chat closing. */
export type AgentJournalNotAnswered = 'stop' | 'close'

/** The write-ahead submission row, projected. `unknown` is a displayed state:
 *  the turn reads as delivery unconfirmed, never as sent and never as failed. */
export type AgentJournalSubmission = {
  clientMessageId: string
  /** Execution fence of the latest dispatch attempt or recovery. */
  fence: number
  payloadFingerprint: string
  dispatchState: AgentJournalDispatchState
  /** Provider item identity adopted on accept; null otherwise. */
  providerItemId: string | null
  /** Terminal reason on `rejected`: a sentence a person can read, or one of the legacy markers
   *  older clients already recognise. On `unknown`, the doubt marker. */
  reason: string | null
  /** On `rejected`, why, typed; absent on rows from older hosts. */
  rejection?: UnreadAgentSessionFailureFact
  submittedAt: number
  resolvedAt: number | null
  /** Where the journal wrote this submission's row: its sequence, recomputed on every fold and
   *  never stored. Needed because a rejected send's own row moves to its rejection, which erases
   *  where it was sent. Absent from hosts that predate it. */
  submittedSequence?: number
  /** On `rejected`: the turn a Codex send was answered into, when that turn ended without taking
   *  it. null: the host recorded that it was answered into no turn, as every other rejection is
   *  (Claude, a queued message taken back before handover, restart recovery). Absent: written
   *  before this field existed, or not rejected. A stored value this build cannot read is null.
   *  On `accepted`: the running turn the send joined, which another send opened; absent when it
   *  opened its own or the provider did not say. */
  answeredInTurn?: AgentJournalAnsweredTurn | null
  /** On `accepted`: a Stop ('stop') or a close ('close') ended the turn before the agent read this
   *  steer, so nothing answered it. The agent keeps it. Readers ignore other values. */
  notAnswered?: string
  /** Set when crash reconciliation resolved the dispatch, not the provider. A live
   *  `unknown` is a send still outstanding; a recovered one outlived its writer. */
  recovered?: true
  /** The host accepted this send to hand over later; absent on sends dispatched as they were
   *  recorded (older hosts). With no `handedOverAt` yet, a pending one is still queued. */
  handoverRecorded?: true
  /** When the host handed it to the provider (its `dispatch{pending}` row). */
  handedOverAt?: number
  /** Host-only: the submission row's sequence, which tells which host process accepted it. Set
   *  only on a send accepted for later handover. The snapshot still carries it, but the submission
   *  schema omits it; no released client reads it, and clients read `submittedSequence` instead. */
  acceptedSequence?: number
  /** The queued draft this submission hands off; absent for a direct send. Read this, never
   *  a draft id compared with `clientMessageId`. */
  queuedMessageId?: string
  /** Who asked for this turn. A snapshot may omit it, so never infer a host retry from the ID. */
  origin?: 'client' | 'host'
  /** The usage-limited turn this automatic send goes on with. */
  continuesTurnItemId?: string
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
  /** Who it is from: the kind of its `AgentSessionMessageSource` ('user' or 'agent'), so a restart
   *  or a close keeps only a person's unsent send as a card. Only the kind: the senders stay on the
   *  card, host-only, and publishing them here would need a strip. A newer build's kind is kept as
   *  written, never read as absent. Absent when its sender named none (a dispatch preamble, a restart continuation). */
  source?: { kind: string }
  /** On a rejected send the host kept as a card: that card's message id. The text lives on the
   *  card, so no surface draws this send, before or after the card is sent, edited or deleted.
   *  Recorded in the rejection's own transaction (`journal-unsent-send-hold.ts`). */
  keptAsQueuedMessageId?: string
  /** Immutable choices captured on acceptance and applied when the agent is handed the message;
   *  absent on older submissions. The host's alone: clients ignore it. */
  options?: AgentSessionExecutionOptions
  /** Target agent pick captured on acceptance and applied at handover; absent on older builds. */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Host-only: the client's target only pinned the agent the chat already ran, with no choices
   *  of its own, so nobody picked an agent. Absent on older submissions, which count as picks. */
  defaultTarget?: true
  /** Host-only: a host send of a person's queued card whose target is their pick, so it counts
   *  as one as their immediate send would. Absent on older submissions. */
  personPick?: true
}
/** Durable answer to "did my send land?", keyed by client message id. Only an
 *  `accepted` dispatch mints one, and it outlives the journal tail. */
export type AgentJournalAcceptanceReceipt = {
  clientMessageId: string
  providerItemId: string
  cursor: AgentJournalCursor
  acceptedAt: number
}
// ─── Snapshots and cursor resume ────────────────────────────────────────────

export type AgentJournalSnapshot = {
  sessionId: string
  cursor: AgentJournalCursor
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
}

/** Every cursor-resume failure forces a clean client snapshot reload. */
export type AgentJournalResetReason =
  | 'epoch_changed'
  | 'cursor_ahead'
  | 'cursor_compacted'
  | 'journal_gap'
  | 'schema_unreadable'
