import type { JournalOpenRecoveryResult } from './writing/journal-sql-open-command'
import type { JournalItemEcho } from './projection/journal-item-echo'
import type { AgentJournalDispatchRejection } from '#shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalAnsweredTurnIdentity,
  AgentJournalItemBody,
  AgentJournalResolution,
  AgentJournalRenderItem,
  AgentJournalMessageItem,
  AgentJournalNotAnswered,
  AgentJournalProducerLinkage,
  AgentJournalResetReason,
  AgentJournalRowAttribution,
  AgentJournalTurnItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentJournalCursor,
  AgentJournalItemIdentity,
  AgentSessionJournalIdentity
} from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentSessionMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { JournalSqlDatabase } from './database/journal-sql-database'
import type { JournalLifecycleMutationInput } from './writing/journal-lifecycle-mutation'
import type { JournalRowsRead } from './replay/journal-read-row'
import type { JournalOperationReceipt } from './writing/journal-row-writer'
import type { UsageLimitContinueIdentity } from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type { JournalStopEvent } from './durable-rows/journal-row-schema'
import type { structuredAgentSessionCommandTurn } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { QueuedMessageOwed } from './queued-messages/queued-message-consume-error'
import type { StaleStructuredAgentSessionStateInput } from '../agent-session-wire/termination/structured-agent-session-stale-state-settlement'
import type { StructuredAgentSessionExitSettlement } from '../agent-session-wire/termination/structured-agent-session-leftover-settlement'

export type JournalStaleSettlementInput = Omit<StaleStructuredAgentSessionStateInput, 'journal'>

export type JournalDeadGenerationSettlementInput = Omit<
  JournalStaleSettlementInput,
  'acquisitionGeneration'
> & {
  exit?: StructuredAgentSessionExitSettlement
  continuingInputs: readonly string[]
  finalizingInputs: readonly { clientMessageId: string; settlementOwner?: true }[]
}

/** Running root turns under `fence` other than `liveTurnId` are over; selected at the write. */
export type JournalUnheldTurnsSettlementInput = {
  sessionId: string
  fence: number
  generation: string
  liveTurnId: string | null
}

export type JournalStartFailureSettlementInput = AgentJournalDispatchRejection & {
  startKey: string
  clientMessageId: string | null
  fence: number
}

export type JournalPromptMutationInput = {
  itemId: string
  expectedRevision: number
  kind?: 'approval' | 'question'
  resolution: AgentJournalResolution
  options: JournalItemAppendOptions
  /** A card Cancel after its own Stop or interrupt: its dismissal replaces the cancellation that
   *  Stop or interrupt led the provider to write first. */
  replacesProviderCancel?: true
}

/** Marks answered questions as handed to the provider; an item no longer resolved is left alone. */
export type JournalPromptDeliveredInput = {
  delivered: readonly string[]
  options: JournalItemAppendOptions
}

export type AgentSessionJournalOptions = {
  identity: AgentSessionJournalIdentity
  database: JournalSqlDatabase
  now?: () => number
  mintEpoch?: () => string
  /** Cancel a pending open. A recovery already submitted still drains on the database lane. */
  signal?: AbortSignal
  recover?: { fence: number }
  /** The last run's writer is still running (kept by the terminal host), so its live work is too. */
  keptWriter?: true
  locked?: true
  onRecoveryFailure?: (failure: JournalOpenRecoveryResult['failures'][number]) => void
  /** Saves a person's Stop of limited work in the same commit as the rows that reveal it. */
  withdrawStoppedCut?: (cut: UsageLimitContinueIdentity) => JournalOperationReceipt | undefined
}

export type JournalReadSince =
  | ({ ok: true; cursor: AgentJournalCursor } & JournalRowsRead)
  | { ok: false; reset: AgentJournalResetReason }

export type ResolveDispatchInput = {
  clientMessageId: string
  fence: number
  recovered?: true
} &
  /** Null identity means the provider accepted without echoing an item, e.g. an in-place command. */
  (
    | {
        state: 'accepted'
        providerIdentity: AgentJournalItemIdentity | null
        /** The running turn it joined, which another send opened; absent when it opened its own. */
        answeredInTurn?: AgentJournalAnsweredTurnIdentity
        /** A Stop or a close ended the turn before the agent read this steer. */
        notAnswered?: AgentJournalNotAnswered
      }
    /** Handover scope: live root turn, otherwise thread. */
    | {
        state: 'pending'
        turnScope: AgentJournalTurnScope
        carries?: readonly string[]
        /** When its preparation began; the row's own time otherwise. */
        handedOverAt?: number
      }
    /** Generate both legacy reason text and typed rejection with agentSessionFailureWords. */
    | ({
        state: 'rejected'
        keptAsQueuedMessageId?: string
        answeredInTurn?: AgentJournalAnsweredTurnIdentity
        /** Only a normal close or quit: a direct send never sent keeps its words as a card. */
        requeueUnrun?: true
      } & AgentJournalDispatchRejection)
    | { state: 'unknown'; reason?: string | null }
  )

export type JournalAppendResult = {
  cursor: AgentJournalCursor
  itemId: string
  revision: number
}

export type JournalLateDispatchInput =
  | Extract<ResolveDispatchInput, { state: 'accepted' | 'unknown' }>
  | (Extract<ResolveDispatchInput, { state: 'rejected' }> & { unrun?: true })

export type JournalItemAppendOptions = AgentJournalRowAttribution & {
  /** Resolve the provider's stopped turn at the write position, falling back to turnScope. */
  onlyBetweenTurns?: true
  stoppedTurnId?: string
  echoOf?: JournalItemEcho['echoOf']
  /** A new row goes where this message was handed over, ahead of everything the agent did with it. */
  atHandoverOf?: string
  fence: number
  /** Provider execution provenance; host bookkeeping omits it to retain the item's owner. */
  ownerFence?: number
  /** Fence of the reusable child process producing this write. */
  executionOwner?: number
  observedAt?: number
  recovered?: true
}
export type JournalTombstoneInput = { fence: number }

export type JournalItemLinkageVisitor = (
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody,
  attribution: AgentJournalProducerLinkage & { turnScope?: AgentJournalTurnScope },
  item: AgentJournalRenderItem
) => void

export type JournalLifecycleBatchInput = {
  settlementId: string
  mutations: readonly JournalLifecycleMutationInput[]
  fence: number
  /** Provider generation producing every item; host bookkeeping omits it. */
  ownerFence?: number
  recovered?: true
  /** Commit settlement verdicts before item rows. */
  dispatches?: readonly ResolveDispatchInput[]
  /** Atomically reject queued sends before the batch; skip the batch when none remain. */
  rejectsQueued?: AgentJournalDispatchRejection
  keepFailedStart?: boolean
  /** Preparation exhausted without writing, even if the handover was already saved. */
  returnCard?: true
}

export type JournalSubmissionInput = {
  clientMessageId: string
  payloadFingerprint: string
  body: AgentJournalMessageItem
  fence: number
  /** Acceptance precedes handover; dispatch/pending records delivery later. */
  handoverRecorded?: true
  /** Derived from consume; caller-provided values must match. */
  queuedMessageId?: string
  origin?: 'client' | 'host'
  continuesTurnItemId?: string
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
  /** Persist only the sender kind. */
  source?: Pick<AgentSessionMessageSource, 'kind'>
  options?: AgentSessionExecutionOptions
  targetSelection?: StructuredAgentSessionTargetSelection
}

/** The submission's queue link constitutes the entire handoff. */
export type JournalSubmissionConsume = {
  messageId: string
  expect: 'waiting' | 'returned'
  /** Re-asked in the handover transaction: an agent's message can stop being owed while it waits. */
  owed?: () => QueuedMessageOwed
}

export type JournalItemAppendInput = {
  identity: AgentJournalItemIdentity
  body: AgentJournalItemBody
  options: JournalItemAppendOptions
}

export type JournalShutdownCutInput = {
  identity: AgentJournalItemIdentity
  body: Extract<AgentJournalItemBody, { kind: 'status' }>
  turnItemId: string
  fence: number
}

export type JournalCommandOpenInput = Pick<
  Extract<ResolveDispatchInput, { state: 'pending' }>,
  'clientMessageId' | 'fence' | 'turnScope'
> & { submittedAt: number }

/** Reads what a queued send will carry; only its claim marks the send handed over. */
export type JournalHandoverInput = Pick<
  Extract<ResolveDispatchInput, { state: 'pending' }>,
  'clientMessageId' | 'fence' | 'turnScope'
> & {
  body: AgentJournalMessageItem
  /** The agent preparing a queued card's send, which can differ from the one that admitted it. */
  provider?: StructuredAgentId
}

export type JournalHandoverClaimInput = Pick<
  Required<Extract<ResolveDispatchInput, { state: 'pending' }>>,
  'clientMessageId' | 'fence' | 'turnScope' | 'carries' | 'handedOverAt'
> & {
  /** Names the attempt: a later one can reuse the message id. */
  acceptedSequence: number | undefined
  /** The same owner's claim, moved to its new agent process. */
  renew: boolean
}

export type JournalCommandSettlementInput = {
  dispatch: Extract<ResolveDispatchInput, { state: 'rejected' | 'unknown' }>
  failureBody?: Extract<AgentJournalItemBody, { kind: 'status' }>
}

export type JournalStopAcceptanceInput = {
  event: Omit<JournalStopEvent, 'at'>
  fence: number
  /** Read the live turn when the event is written. */
  liveTurnId: () => string | null
  /** The connector's cloud tells a message this Stop takes back with its turn (stop_covered). */
  coversConnectorFollowUps?: true
}

export type JournalStopAcceptance = {
  mark: AgentJournalCursor
  withdrawn: string[]
  /** Explicitly named turn, otherwise the turn live at write time. */
  turnId: string | null
}

export type JournalCommandOpenResult = {
  turn: ReturnType<typeof structuredAgentSessionCommandTurn>
  running: AgentJournalTurnItem
}
