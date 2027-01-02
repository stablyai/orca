import type { ClaudeUpdateTarget } from './continuation/journal-sql-claude-update'
import type { JournalRestartCut } from './history/journal-sql-restart-cut'
import type { JournalPreviewKind } from './items/journal-preview-item-projection'
import type {
  AgentJournalAcceptanceReceipt,
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { JournalItemLinkageVisitor } from './journal-store-contracts'
import type {
  JournalHistoryItem,
  JournalHistoryReadOptions,
  JournalHistoryPrompt
} from './history/journal-history-items'
import type { JournalReducerState } from './projection/journal-reducer'
import type { JournalItemEcho } from './projection/journal-item-echo'
import type { JournalThreadGoalSource } from './projection/journal-thread-goal-source'
import type { ClaudeJournalSnapshot } from '../../claude/subagents/claude-subagent-journaled-identities'
import type { JournalInputReader } from './input-order/journal-input-reads'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalStatusState } from './status/journal-status-state'
import type { NativeChatOrcaStopCut } from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { HostUnresponsiveCut, UnresponsiveCutTarget } from './journal-sql-unresponsive-cut'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  JournalStatusIndicatorRead,
  JournalStatusIndicators
} from './status/journal-status-indicators'
import type {
  JournalExecutionOutputProbe,
  JournalOutgrownChild,
  JournalOutgrownChildRead,
  JournalRestartProgress
} from './item-lifecycle/journal-lifecycle-reads'

/** The kinds a visit decodes, whole or (non-card kinds only) as previews. */
export type JournalItemKindsSelection =
  | { kinds: readonly AgentJournalItemBody['kind'][]; outputs?: undefined }
  | {
      kinds: readonly JournalPreviewKind[]
      /**
       * For visitors that read only ids, kinds, linkage, position, revision, turn facts and a
       * status row's presentation and context clear. Each item comes back as a `JournalPreviewItem`
       * bounded by `JOURNAL_PREVIEW_ITEM_MAX_BYTES` (98,304 B): see its contract.
       */
      outputs: 'preview'
    }

/** Which items a visit decodes; a database serves only the named kinds, in sequence order. */
export type JournalItemFilter = JournalItemKindsSelection & {
  /** Only rows still saved as running, found through the unsettled-row index. */
  running?: boolean
  /** Only rows this subagent produced (its own section), so its rows are read without the chat's. */
  agentId?: string
  /** Aborted: no further page is read, and the visit rejects. */
  signal?: AbortSignal
}

export type JournalNamedTurn = {
  scope: Extract<AgentJournalTurnScope, { kind: 'turn' }> | null
  removed: boolean
}

export type JournalMessageOptions = { ordinaryMessage: boolean; runningTurn: boolean }

/** A tool output or patch at `items[index]` whose head is an excerpt; the whole text is read in chunks. */
export type JournalContinuedPayload = {
  index: number
  itemId: string
  revision: number
  field: JournalContinuedField
  /** Stored UTF-8 length of the whole text. */
  bytes: number
}

type JournalContinuedField = 'output' | 'patch'

export const MAX_CONTINUATION_EXCERPTS = 32

export type JournalContinuationContext = {
  cursor: AgentJournalCursor
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  continued: readonly JournalContinuedPayload[]
  truncated: boolean
  promptEligibilityPending?: true
  /** Populated when `boundary.checkHistoryOnly` is true; O(1) indexed check independent of reply budgets. */
  hasConversationHistory?: boolean
  /** Populated when `boundary.checkConsumedAtOrAfterFence` is set; true if an ordinary prompt was already accepted at or after that fence. */
  handoffAlreadyConsumed?: boolean
}

export type JournalContinuationBoundary = {
  beforeFence: number
  excludeSubmission: string
  /** Keep the newest items within this UTF-8 byte budget so large chats stay under the reader reply limit. */
  maxReplyBytes?: number
  /** Return only `hasConversationHistory` via O(1) indexed checks, loading no item payloads. */
  checkHistoryOnly?: true
  /** Return only `handoffAlreadyConsumed` via O(1) indexed check on accepted submissions at or after this fence. */
  checkConsumedAtOrAfterFence?: number
  /** Skip status and reasoning rows within a bounded recent scan so diagnostic tails cannot crowd out conversation history. */
  excludeStatus?: true
  /** Hard upper bound on rows scanned from `journal_items_visible_position` when filtering excluded rows. */
  maxScanRows?: number
  /** With `excludeStatus`: when the scan stopped early, spend spare reply bytes on prompts and replies before it. */
  fillEarlierMessages?: true
}

export type JournalContinuationExcerpt = Pick<
  JournalContinuedPayload,
  'itemId' | 'revision' | 'field'
>

export type JournalContinuationSpill = JournalContinuationExcerpt & {
  /** A new private file the reader writes the whole stored UTF-8 text to. */
  path: string
}

export type JournalOptionsContext = {
  floor: AgentJournalCursor | null
  goalSource: JournalThreadGoalSource
  contextUsage?: AgentSessionContextUsage
}

/** Reads a chat answers from its database; scans are filtered so none decodes the whole chat. */
export type AgentSessionJournalReads = {
  statusIndicators(input: JournalStatusIndicatorRead): Promise<JournalStatusIndicators>
  statusState(currentFence?: number | null): Promise<JournalStatusState>
  input: JournalInputReader
  terminalUsageLimitStatus(turnItemId: string): Promise<{ observedAt?: number } | null>
  /** `switchingFrom`, the chat's agent, also looks past messages still waiting to switch to another. */
  usageLimitCut(options?: {
    signal?: AbortSignal
    switchingFrom?: string
  }): Promise<HostUsageLimitCut | null>
  usageLimitSweepCut(options?: { signal?: AbortSignal }): Promise<HostUsageLimitCut | null>
  usageLimitCutBounded(
    maxRows: number,
    options?: { signal?: AbortSignal }
  ): Promise<{ bounded: boolean; cut: HostUsageLimitCut | null }>
  orcaStopCut(): Promise<NativeChatOrcaStopCut | null>
  /** The latest turn its agent could not run, crashed in, or lost to a busy provider; or the
   *  `target` send it never took, or the turn Orca stopped as hung. */
  unresponsiveCut(target?: UnresponsiveCutTarget): Promise<HostUnresponsiveCut | null>
  contextFloor(): Promise<AgentJournalCursor | null>
  cursor(): Promise<AgentJournalCursor>
  physicalCursor(signal?: AbortSignal): Promise<AgentJournalCursor>
  lastActivityAt(): Promise<number>
  historyOrigin(signal?: AbortSignal): Promise<JournalReducerState['historyOrigin']>
  item(itemId: string): Promise<AgentJournalRenderItem | null>
  itemBody(itemId: string): Promise<AgentJournalItemBody | null>
  itemFence(itemId: string): Promise<number | undefined>
  itemProvenance(
    itemId: string
  ): Promise<JournalItemEcho & { ownerFence?: number; executionOwner?: number }>
  hasRecordedItem(itemId: string): Promise<boolean>
  hasItems(signal?: AbortSignal): Promise<boolean>
  presentationRemoved(itemId: string): Promise<boolean>
  canonicalItemId(itemId: string): Promise<string>
  canonicalItemIds(
    itemIds: readonly string[]
  ): Promise<readonly { itemId: string; canonicalItemId: string }[]>
  historyItems(
    itemIds: readonly string[],
    options?: JournalHistoryReadOptions
  ): Promise<readonly JournalHistoryItem[]>
  hasClaudeHistoryItems(
    itemIds: readonly string[],
    blockPrefixes: readonly string[],
    signal?: AbortSignal
  ): Promise<boolean>
  claudeHistoryPrompts(
    sessionId: string,
    uuids: readonly string[],
    signal?: AbortSignal
  ): Promise<readonly JournalHistoryPrompt[]>
  submission(clientMessageId: string): Promise<AgentJournalSubmission | undefined>
  /** `family`: the current send a queued card of that id was handed over as (its admission family),
   *  else the send of that id. */
  submissionBody(
    clientMessageId: string,
    options?: { family?: true }
  ): Promise<AgentJournalMessageItem | null>
  receiptFor(clientMessageId: string): Promise<AgentJournalAcceptanceReceipt | null>
  pendingSubmissions(): Promise<AgentJournalSubmission[]>
  lastProviderActivityAt(fence: number): Promise<number | undefined>
  runningTurn(options?: {
    signal?: AbortSignal
    root?: true
  }): Promise<{ item: AgentJournalRenderItem; turnId: string } | null>
  newestTurn(): Promise<AgentJournalTurnLifecycle | null>
  namedTurn(turnId: string): Promise<JournalNamedTurn>
  messageOptions(clientMessageId: string): Promise<JournalMessageOptions>
  continuationContext(
    boundary?: JournalContinuationBoundary,
    signal?: AbortSignal
  ): Promise<JournalContinuationContext>
  /** Reads the newest candidates first and returns null slots for skipped outputs. */
  continuationExcerpts(
    epoch: string,
    parts: readonly JournalContinuationExcerpt[],
    signal?: AbortSignal
  ): Promise<readonly (string | null)[]>
  /** Bytes written, or null once the item is gone or revised (nothing written). */
  continuationSpill(spill: JournalContinuationSpill): Promise<number | null>
  /** The newest turn and its rows a restart settled, for the offer a crash leaves. */
  restartCut(): Promise<JournalRestartCut>
  /** The newest presented root user prompt, excluding commands, as restart offers preview it. */
  latestPrompt(): Promise<string>
  restartProgress(cursor: AgentJournalCursor): Promise<JournalRestartProgress>
  claudeUpdate(): Promise<ClaudeUpdateTarget | null>
  outgrownChild(input: JournalOutgrownChildRead): Promise<JournalOutgrownChild>
  executionOutputMatches(
    probe: JournalExecutionOutputProbe,
    signal?: AbortSignal
  ): Promise<readonly number[]>
  threadGoalSource(): Promise<JournalThreadGoalSource>
  /** Saved Claude aliases, attempts, roster and goal, read per acquisition and epoch replacement. */
  claudeSnapshot(): Promise<ClaudeJournalSnapshot>
  optionsContext(includeUsage: boolean): Promise<JournalOptionsContext>
  visitItems(filter: JournalItemFilter, visit: JournalItemLinkageVisitor): Promise<void>
}
