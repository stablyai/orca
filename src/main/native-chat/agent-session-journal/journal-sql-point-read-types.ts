import type { ClaudeUpdateTarget } from './continuation/journal-sql-claude-update'
import type { AgentSessionContinuationContext } from '#shared/agent-session/agent-session-wire'
import type { JournalSendContextRetained } from './submissions/journal-domain-send-context-retained'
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
import type { JournalOutlineCache } from './outline/journal-outline-checkpoint'
import type { JournalBotAsk } from '../../../shared/bots/needs-you/bot-ask-row'
import type {
  JournalMailAttempt,
  JournalMailObservation
} from './submissions/journal-mail-observation'
import type { JournalRequestFailureRead } from './request-failures/journal-request-failure'
import type { JournalRewindCut, JournalRewindSelection } from './rewind/journal-domain-rewind-cut'
import type { AgentSessionConversationOutline } from '../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { JournalForkBoundary, JournalSavedContent } from './forks/journal-domain-fork-reads'
import type { JournalRequestFailureResult } from './request-failures/journal-sql-request-failure-read'
import type {
  JournalConsumerRead,
  JournalConsumerReadResult
} from './chat-reads/journal-domain-consumer-reads'
import type { JournalRewindTarget } from './rewind/journal-domain-rewind-target'
import type {
  JournalGenerationRead,
  JournalGenerationResult
} from './item-lifecycle/journal-generation-read'
import type {
  JournalPublicationRead,
  JournalPublicationReadResult
} from './chat-reads/journal-domain-publication-read'
import type { JournalObserverRead, JournalObserverResult } from './status/journal-observer-read'
import type { JournalSqlWorkRead, JournalSqlWorkResult } from './current-work/journal-work-read'
import type {
  AgentJournalAcceptanceReceipt,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalReducerState } from './projection/journal-reducer'
import type { JournalItemEcho } from './projection/journal-item-echo'
import type { JournalInputRead, JournalInputReadResult } from './input-order/journal-input-reads'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalStatusState } from './status/journal-status-state'
import type { NativeChatOrcaStopCut } from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type {
  JournalStatusIndicatorRead,
  JournalStatusIndicators
} from './status/journal-status-indicators'
import type { JournalLatestStop } from './context-epochs/journal-stop-turn-end'
import type {
  JournalSqlQueueRead,
  JournalSqlQueueReadResult
} from './store/journal-sql-queued-messages'
import type { JournalSqlItemRead, JournalSqlItemReadResult } from './history/journal-sql-item-reads'
import type {
  JournalFindContextRead,
  JournalFindContextResult,
  JournalFindRowsRead,
  JournalFindRowsResult,
  JournalFindTextsRead,
  JournalFindTextsResult
} from './find/journal-find-reads'
import type {
  JournalAcpHistory,
  JournalAcpHistoryItems,
  JournalAcpHistoryItemsRead,
  JournalAcpHistoryRead,
  JournalAcpHistoryRow,
  JournalAcpHistoryRowsRead
} from './provider-history/journal-domain-acp-history'
import type { JournalAcpBackgroundTasksRead } from './provider-history/journal-domain-acp-background-tasks'

export type JournalSqlPointRead = {
  sessionId: string
  operation:
    | JournalFindContextRead
    | JournalFindRowsRead
    | JournalFindTextsRead
    | { kind: 'mail-observation'; attempt: JournalMailAttempt }
    | {
        kind: 'fork-boundary'
        itemId: string
        inheritedAnchor?: string
        compareSubmissions: boolean
      }
    | { kind: 'saved-content' }
    | { kind: 'continuation-transcript'; input: ContinuationTranscript }
    | { kind: 'conversation-outline'; budgetBytes: number }
    | { kind: 'rewind-target'; itemId: string }
    | { kind: 'rewind-cut'; target: JournalRewindSelection }
    | { kind: 'history-source-items'; clientMessageIds: readonly string[] }
    | { kind: 'bot-asks'; limit: number }
    | { kind: 'provider-turn-in-namespace'; namespace: string; sinceFence?: number }
    | { kind: 'saved-item-ids'; itemIds: readonly string[] }
    | {
        kind: 'turn-answers-conversation'
        turnId: string
        conversation: { source: string; externalId: string }
      }
    | { kind: 'codex-replies'; input: CodexRepliesRead }
    | ({ kind: 'codex-history' } & CodexHistoryRead)
    | { kind: 'pi-history'; lineage: readonly string[] }
    | { kind: 'claude-history-head'; sessionId: string }
    | JournalAcpHistoryRead
    | JournalAcpHistoryItemsRead
    | JournalAcpHistoryRowsRead
    | JournalAcpBackgroundTasksRead
    | { kind: 'generation'; input: JournalGenerationRead }
    | { kind: 'observer'; input: JournalObserverRead }
    | { kind: 'work'; input: JournalSqlWorkRead }
    | { kind: 'status-indicators'; input: JournalStatusIndicatorRead }
    | { kind: 'status-state'; currentFence?: number | null }
    | { kind: 'terminal-usage-limit-status'; turnItemId: string }
    | { kind: 'usage-limit-cut'; switchingFrom?: string }
    | { kind: 'usage-limit-sweep-cut' }
    | { kind: 'usage-limit-cut-bounded'; maxRows: number }
    | { kind: 'orca-stop-cut' }
    | { kind: 'input-read'; operation: JournalInputRead }
    | { kind: 'metadata' }
    | { kind: 'item'; itemId: string }
    | { kind: 'item-detail'; itemId: string }
    | { kind: 'item-launch-account'; itemId: string }
    | { kind: 'handoff-carrier'; clientMessageId: string }
    | { kind: 'submission'; clientMessageId: string }
    | { kind: 'submission-body'; clientMessageId: string; family?: true }
    | { kind: 'acceptance'; clientMessageId: string }
    | { kind: 'item-provenance'; itemId: string }
    | { kind: 'has-recorded-item'; itemId: string }
    | { kind: 'has-items' }
    | { kind: 'presentation-removed'; itemId: string }
    | { kind: 'canonical-item-id'; itemId: string }
    | { kind: 'provider-activity'; fence: number }
    | { kind: 'latest-stop' }
    | { kind: 'accepted-send-unopened' }
    | { kind: 'send-context-retained'; operationId: string; fence: number }
    | { kind: 'turn-removed'; turnId: string }
    | { kind: 'queue'; operation: JournalSqlQueueRead }
    | JournalSqlItemRead
    | JournalPublicationRead
    | JournalConsumerRead
    | { kind: 'claude-update' }
    | JournalRequestFailureRead
}

export type JournalSqlPointReadResult =
  | JournalFindContextResult
  | JournalFindRowsResult
  | JournalFindTextsResult
  | { kind: 'mail-observation'; observation: JournalMailObservation }
  | { kind: 'rewind-cut'; cut: JournalRewindCut | null }
  | { kind: 'fork-boundary'; boundary: JournalForkBoundary }
  | { kind: 'saved-content'; content: JournalSavedContent }
  | { kind: 'continuation-transcript'; transcript: AgentSessionContinuationContext }
  | {
      kind: 'conversation-outline'
      outline: AgentSessionConversationOutline
      cache?: JournalOutlineCache
    }
  | { kind: 'claude-update'; target: ClaudeUpdateTarget | null }
  | JournalRequestFailureResult
  | { kind: 'rewind-target'; target: JournalRewindTarget }
  | { kind: 'history-source-items'; items: AgentJournalRenderItem[] }
  | { kind: 'bot-asks'; asks: JournalBotAsk[] }
  | { kind: 'provider-turn-in-namespace'; present: boolean }
  | { kind: 'saved-item-ids'; itemIds: string[] }
  | { kind: 'turn-answers-conversation'; answered: boolean }
  | { kind: 'codex-replies'; order: ReturnType<typeof readCodexReplies> }
  | { kind: 'codex-history'; history: CodexHistoryJournalView }
  | { kind: 'pi-history'; history: ReturnType<typeof readJournalDomainPiHistory> }
  | { kind: 'claude-history-head'; head: ClaudeHistoryHead }
  | { kind: 'acp-history'; history: JournalAcpHistory }
  | ({ kind: 'acp-history-items' } & JournalAcpHistoryItems)
  | { kind: 'acp-history-rows'; rows: JournalAcpHistoryRow[] }
  | { kind: 'acp-background-tasks'; items: AgentJournalRenderItem[] }
  | { kind: 'generation'; generation: JournalGenerationResult }
  | { kind: 'observer'; observation: JournalObserverResult }
  | { kind: 'work'; answer: JournalSqlWorkResult }
  | { kind: 'status-indicators'; indicators: JournalStatusIndicators }
  | { kind: 'status-state'; status: JournalStatusState }
  | { kind: 'terminal-usage-limit-status'; status: { observedAt?: number } | null }
  | { kind: 'usage-limit-cut'; cut: HostUsageLimitCut | null }
  | { kind: 'usage-limit-sweep-cut'; cut: HostUsageLimitCut | null }
  | { kind: 'usage-limit-cut-bounded'; bounded: boolean; cut: HostUsageLimitCut | null }
  | { kind: 'orca-stop-cut'; cut: NativeChatOrcaStopCut | null }
  | { kind: 'input-read'; result: JournalInputReadResult }
  | {
      kind: 'metadata'
      cursor: AgentJournalCursor
      physicalCursor: AgentJournalCursor
      oldestSequence: number
      highestFence: number
      queueRevision: string
      queueWaitingCount: number
      lastActivityAt: number
      historyOrigin: JournalReducerState['historyOrigin']
    }
  | { kind: 'item'; item: AgentJournalRenderItem | null }
  | { kind: 'item-detail'; item: AgentJournalRenderItem | null }
  | { kind: 'item-launch-account'; account: AgentSessionLaunchedAccount | undefined }
  | { kind: 'handoff-carrier'; retained: boolean; submission?: AgentJournalSubmission }
  | { kind: 'submission'; submission: AgentJournalSubmission | undefined }
  | { kind: 'submission-body'; body: AgentJournalMessageItem | null }
  | { kind: 'acceptance'; receipt: AgentJournalAcceptanceReceipt | null }
  | {
      kind: 'item-provenance'
      provenance: JournalItemEcho & { ownerFence?: number; executionOwner?: number }
    }
  | { kind: 'has-recorded-item'; recorded: boolean }
  | { kind: 'has-items'; hasItems: boolean }
  | { kind: 'presentation-removed'; removed: boolean }
  | { kind: 'canonical-item-id'; itemId: string }
  | { kind: 'provider-activity'; at: number | undefined }
  | { kind: 'latest-stop'; stop: JournalLatestStop | null }
  | { kind: 'accepted-send-unopened'; unopened: boolean }
  | { kind: 'send-context-retained'; check: JournalSendContextRetained }
  | { kind: 'turn-removed'; removed: boolean }
  | { kind: 'queue'; result: JournalSqlQueueReadResult }
  | JournalSqlItemReadResult
  | JournalPublicationReadResult
  | JournalConsumerReadResult
