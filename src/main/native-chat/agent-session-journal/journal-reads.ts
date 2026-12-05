import type { JournalRestartCut } from './journal-sql-restart-cut'
import type { JournalPreviewKind } from './journal-preview-item-projection'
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
} from './journal-history-items'
import type { JournalReducerState } from './projection/journal-reducer'
import type { JournalItemEcho } from './projection/journal-item-echo'
import type { JournalThreadGoalSource } from './projection/journal-thread-goal-source'
import type { ClaudeJournalSnapshot } from '../../claude/subagents/claude-subagent-journaled-identities'
import type { JournalInputReader } from './journal-input-reads'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalStatusState } from './journal-status-state'
import type { NativeChatOrcaStopCut } from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  JournalStatusIndicatorRead,
  JournalStatusIndicators
} from './journal-status-indicators'
import type {
  JournalOutgrownChild,
  JournalOutgrownChildRead,
  JournalRestartProgress
} from './journal-lifecycle-reads'

/** The kinds a visit decodes, whole or (non-card kinds only) as previews. */
export type JournalItemKindsSelection =
  | { kinds: readonly AgentJournalItemBody['kind'][]; outputs?: undefined }
  | {
      kinds: readonly JournalPreviewKind[]
      /**
       * For visitors that read only ids, kinds, linkage, position, turn facts and a status row's
       * presentation and context clear. Each item comes back as a NON-CANONICAL
       * `JournalPreviewItem` of at most `JOURNAL_PREVIEW_ITEM_MAX_BYTES` (98,304 B): stored outputs
       * as their inline previews, no text tail joined, and a larger row as a `shortened: true`
       * skeleton. A skeleton whose identifiers alone pass that comes alone
       * on its page, with one warning, past both that ceiling and the page budget. Never use its
       * revision or body as a commit dependency, an expected item, or a copied or saved body.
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

/** A key's canonical row revision as a whole read reports it (`null`: no visible row). */
export type JournalItemRevision = {
  itemId: string
  canonicalItemId: string
  revision: number | null
  removed: boolean
}

/** A tool output or patch at `items[index]` whose head is an excerpt; the whole text is read in chunks. */
export type JournalContinuedPayload = {
  index: number
  itemId: string
  revision: number
  field: JournalContinuedField
  /** Stored UTF-8 length of the whole text. */
  bytes: number
}

export type JournalContinuedField = 'output' | 'patch'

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
}

export type JournalContinuationExcerpt = Pick<
  JournalContinuedPayload,
  'itemId' | 'revision' | 'field'
>

export type JournalContinuationSpill = JournalContinuationExcerpt & {
  /** A new private file the reader writes the whole stored UTF-8 text to. */
  path: string
}

/** Reads a chat answers from its database; scans are filtered so none decodes the whole chat. */
export type AgentSessionJournalReads = {
  statusIndicators(input: JournalStatusIndicatorRead): Promise<JournalStatusIndicators>
  statusState(currentFence?: number | null): Promise<JournalStatusState>
  input: JournalInputReader
  usageLimitCut(options?: { signal?: AbortSignal }): Promise<HostUsageLimitCut | null>
  usageLimitCutBounded(
    maxRows: number,
    options?: { signal?: AbortSignal }
  ): Promise<{ bounded: boolean; cut: HostUsageLimitCut | null }>
  orcaStopCut(): Promise<NativeChatOrcaStopCut | null>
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
  /** Revisions only, in batches; never decodes a body, so no row size bounds it. */
  itemRevisions(
    itemIds: readonly string[],
    options?: { signal?: AbortSignal }
  ): Promise<readonly JournalItemRevision[]>
  historyItems(
    itemIds: readonly string[],
    options?: JournalHistoryReadOptions
  ): Promise<readonly JournalHistoryItem[]>
  claudeHistoryPrompts(
    sessionId: string,
    uuids: readonly string[],
    signal?: AbortSignal
  ): Promise<readonly JournalHistoryPrompt[]>
  submission(clientMessageId: string): Promise<AgentJournalSubmission | undefined>
  /** `family`: when no send has that id, the current send a queued card of that id was handed over
   *  as (its admission family). */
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
  outgrownChild(input: JournalOutgrownChildRead): Promise<JournalOutgrownChild>
  threadGoalSource(): Promise<JournalThreadGoalSource>
  /** Saved Claude aliases, attempts, roster and goal, read per acquisition and epoch replacement. */
  claudeSnapshot(): Promise<ClaudeJournalSnapshot>
  contextUsage(): Promise<AgentSessionContextUsage>
  visitItems(filter: JournalItemFilter, visit: JournalItemLinkageVisitor): Promise<void>
}
