import type { AgentSessionContinuationContext } from '#shared/agent-session/agent-session-wire'
import type {
  CodexRepliesRead,
  readCodexReplies
} from './provider-history/journal-domain-codex-replies'
import type { ContinuationTranscript } from '../conversation-context/agent-session-continuation-transcript'
import type { AgentSessionLaunchedAccount } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { CodexHistoryJournalView } from '../../codex/history/journal-views/codex-history-journal-view'
import type { CodexHistoryRead } from './provider-history/journal-domain-codex-history'
import type { ClaudeHistoryHead } from '../../claude/transcripts/claude-transcript-journal-rows'
import type { readJournalDomainPiHistory } from './provider-history/journal-domain-pi-history'
import type { NativeChatTaskList } from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import type { JournalTurnAttribution } from './chat-reads/journal-domain-turn-attribution'
import type { JournalUsageLimitedWorkflow } from './chat-reads/journal-domain-usage-limited-workflows'
import type {
  JournalRequestFailureRead,
  JournalRequestMark
} from './request-failures/journal-request-failure'
import type {
  JournalMailAttempt,
  JournalMailObservation
} from './submissions/journal-mail-observation'
import type { JournalRewindCut, JournalRewindSelection } from './rewind/journal-domain-rewind-cut'
import type { JournalForkBoundary, JournalSavedContent } from './forks/journal-domain-fork-reads'
import type { AgentSessionConversationOutline } from '../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { JournalStopSettleFact } from './writing/journal-writer-host-facts'
import type {
  JournalGenerationRead,
  JournalGenerationResult
} from './item-lifecycle/journal-generation-read'
import type { JournalRewindTarget } from './rewind/journal-domain-rewind-target'
import type { JournalObserverRead, JournalObserverResult } from './status/journal-observer-read'
import type { JournalSqlWorkRead, JournalSqlWorkResult } from './current-work/journal-work-read'
import type { AgentSessionJournalReads } from './journal-reads'
import type {
  JournalAcpHistory,
  JournalAcpHistoryItems,
  JournalAcpHistoryRead,
  JournalAcpHistoryRow
} from './provider-history/journal-domain-acp-history'
import type { JournalAcpBackgroundTasksRead } from './provider-history/journal-domain-acp-background-tasks'
import type { BotMemorySources, BotMemoryAfter } from '../../../shared/bots/turns/bot-memory-source'
import type { JournalBotAsk } from '../../../shared/bots/needs-you/bot-ask-row'
import type { AgentSessionForkedFrom } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentJournalSnapshot,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalLatestStop } from './context-epochs/journal-stop-turn-end'
import type {
  JournalSqlQueueRead,
  JournalSqlQueueReadResult
} from './store/journal-sql-queued-messages'
import type {
  JournalOperationWindow,
  JournalOperationWindowAnchors
} from './operation-window/journal-domain-operation-window'
import type { JournalSendContextRetained } from './submissions/journal-domain-send-context-retained'
import type { JournalSqlFindReads } from './find/journal-find-reads'

export type JournalSqlReads = AgentSessionJournalReads & {
  handoffCarrier(
    clientMessageId: string
  ): Promise<{ retained: boolean; submission?: AgentJournalSubmission }>
  mailObservation(attempt: JournalMailAttempt): Promise<JournalMailObservation>
  itemDetail(itemId: string): Promise<AgentJournalRenderItem | null>
  /** The account the item's turn launched under; undefined when the item has no turn or it was not recorded. */
  itemLaunchAccount(itemId: string): Promise<AgentSessionLaunchedAccount | undefined>
  forkBoundary(
    itemId: string,
    inheritedAnchor: string | undefined,
    compareSubmissions: boolean
  ): Promise<JournalForkBoundary>
  savedContent(): Promise<JournalSavedContent>
  continuationTranscript(input: ContinuationTranscript): Promise<AgentSessionContinuationContext>
  conversationOutline(budgetBytes: number): Promise<AgentSessionConversationOutline>
  requestFailure(kind: JournalRequestMark['kind'], id: string): Promise<AgentJournalSnapshot>
  runningRequest(
    stopSettle?: JournalStopSettleFact,
    exit?: Extract<JournalRequestFailureRead, { kind: 'running-request' }>['exit']
  ): Promise<JournalRequestMark | null>
  rewindTarget(itemId: string): Promise<JournalRewindTarget>
  rewindCut(target: JournalRewindSelection): Promise<JournalRewindCut | null>
  namingPrompt(hostStartedAt?: number): Promise<string>
  turnContinuation(turnItemIds: readonly string[]): Promise<AgentJournalSubmission | null>
  automationRun(messageId: string, inputIds: readonly string[]): Promise<AgentJournalSnapshot>
  /** Where a bot chat's person messages after `after` came from (all when null), never the rows. */
  botMemorySources(after: BotMemoryAfter): Promise<BotMemorySources>
  /** The chat's newest `limit` asks, newest first. */
  botAsks(limit: number): Promise<JournalBotAsk[]>
  /** Automation-result notes since the last clear, with the sends that read them. */
  automationResultNotes(): Promise<AgentJournalSnapshot>
  /** The rows and sends that place these anchors' turns, never the whole conversation. */
  operationWindow(
    anchors: JournalOperationWindowAnchors,
    options?: { signal?: AbortSignal }
  ): Promise<JournalOperationWindow>
  /** Whom a turn acts for, by index over the turn's own rows (never the chat's send history). */
  turnAttribution(turnId: string, through: number): Promise<JournalTurnAttribution>
  /** The same for several turns in one read, in their order. */
  turnAttributions(turnIds: readonly string[], through: number): Promise<JournalTurnAttribution[]>
  /** Whether a turn's opener or a steered send answered `conversation`, stopping on the first match. */
  turnAnswersConversation(
    turnId: string,
    conversation: { source: string; externalId: string }
  ): Promise<boolean>
  promptItem(end: 'first' | 'last'): Promise<AgentJournalRenderItem | null>
  /** The plan last written in the turn of the chat's newest tool call, or null. */
  latestTaskList(): Promise<NativeChatTaskList | null>
  runMentions(
    runId: string
  ): Promise<{ items: AgentJournalRenderItem[]; sent: AgentJournalRenderItem[] }>
  turnRanSince(openedAt: number | null): Promise<boolean>
  /** Resumable Claude workflow runs a usage limit cut short with nobody acting on it since. */
  usageLimitedWorkflows(): Promise<JournalUsageLimitedWorkflow[]>
  /** When the agent was handed (else submitted) its newest accepted send admitted as a person's;
   *  null when none. */
  latestPersonAcceptedAt(): Promise<number | null>
  /** How many of the chat's turns have ended, each once. */
  endedTurnCount(): Promise<number>
  sendFingerprints(): Promise<{ clientMessageId: string; fingerprint: string }[]>
  operationSent(operationId: string): Promise<boolean>
  /** The newest accepted send whose provider id or opener row is this row. */
  acceptedSendOfRow(itemId: string | null): Promise<AgentJournalSubmission | null>
  historySourceItems(clientMessageIds: readonly string[]): Promise<AgentJournalRenderItem[]>
  codexReplies(
    input: CodexRepliesRead,
    signal?: AbortSignal
  ): Promise<ReturnType<typeof readCodexReplies>>
  codexHistory(read: CodexHistoryRead, signal: AbortSignal): Promise<CodexHistoryJournalView>
  piHistory(
    lineage: ReadonlySet<string>,
    signal?: AbortSignal
  ): Promise<ReturnType<typeof readJournalDomainPiHistory>>
  claudeHistoryHead(sessionId: string, signal: AbortSignal): Promise<ClaudeHistoryHead>
  /** One page of ACP catch-up's turn facts, never saved bodies. */
  acpHistory(read: Omit<JournalAcpHistoryRead, 'kind'>): Promise<JournalAcpHistory>
  /** Position and placement of the named visible rows. */
  acpHistoryRows(itemIds: readonly string[]): Promise<JournalAcpHistoryRow[]>
  /** One byte-budgeted page of saved rows by key, as an item visit shortens them. */
  acpHistoryItems(itemIds: readonly string[]): Promise<JournalAcpHistoryItems>
  /** Expired background-task rows for one ACP provider thread, without scanning chat history. */
  acpBackgroundTasks(
    read: Omit<JournalAcpBackgroundTasksRead, 'kind'>
  ): Promise<AgentJournalRenderItem[]>
  hasProviderTurn(nativeId: string, sinceFence?: number): Promise<boolean>
  savedItemIds(itemIds: readonly string[]): Promise<string[]>
  forkMarkerGroup(
    boundary: AgentSessionForkedFrom['childBoundary'],
    previousSequence?: number
  ): Promise<AgentJournalSnapshot>
  projectedStopNotes(
    afterOrdinal?: number,
    limit?: number
  ): Promise<{
    items: AgentJournalRenderItem[]
    nextOrdinal: number | null
  }>
  generation(input?: JournalGenerationRead): Promise<JournalGenerationResult>
  observer(
    input: JournalObserverRead,
    options?: { signal?: AbortSignal }
  ): Promise<JournalObserverResult>
  work(input: JournalSqlWorkRead, options?: { signal?: AbortSignal }): Promise<JournalSqlWorkResult>
  /** The saved latest Stop, without the host's settlement overlay. */
  latestStop(): Promise<JournalLatestStop | null>
  latestAcceptedSendUnopened(): Promise<boolean>
  /** Whether `operationId` was accepted under `fence` with no later `/clear` or compaction row. */
  sendContextRetained(operationId: string, fence: number): Promise<JournalSendContextRetained>
  turnWasRemoved(turnId: string): Promise<boolean>
  queue(
    operation: JournalSqlQueueRead,
    options?: { signal?: AbortSignal }
  ): Promise<JournalSqlQueueReadResult>
} & JournalSqlFindReads
