import type { RestoredCodexOrder } from './codex-turn-ordinals'
import type { BotBudgetSourceEvidence } from '../../../../shared/bots/bot-daily-budget'
import type { CodexMcpAppCapture } from '../mcp-apps/codex-mcp-apps'
import type { CodexJournalRequestOrigin } from './codex-structured-journal-translation-turn-state'
import type { AgentJournalBoundedPayload } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type {
  CodexDispatchEchoes,
  CodexDispatchRequestOrigin
} from '../turns/codex-structured-dispatch-echo'
import type { AgentSessionDeltaCoalescerDeps } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-delta-coalescer'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  CodexSession,
  CodexStructuredSessionEvent
} from '../session-lifecycle/codex-structured-session-state'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { CodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexHelperName } from '../items/codex-collab-agent-item-translation'
import type { StructuredAgentSessionCommandRun } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

export type CodexJournalItemNotification = Pick<
  Extract<CodexStructuredSessionEvent, { type: 'notification' }>,
  | 'threadId'
  | 'method'
  | 'params'
  | 'observedAt'
  | 'dispatchSequenceAtReceipt'
  | 'helperSnapshot'
  | 'helperRevision'
>

export type CodexActiveJournalItem = {
  threadId: string
  turnId: string | null
  identity: AgentJournalItemIdentity
  item: CodexThreadItem
  /** Preserve helper names in settled collab-call revisions. */
  helperName?: CodexHelperName
  /** Host start time retained for delayed first writes. */
  startedAt?: number
}

export type CodexJournalTranslatorDeps = {
  budgetMeter?: true
  budgetModel?: (threadId: string, turnId: string | null) => string | undefined
  account?: () => AgentSessionAccountKind | undefined
  /** The primary thread's model, for a rejection that names none. */
  model?: () => string | undefined
  /** Codex runs on this machine (not WSL or another host), so a local time its text names is ours. */
  localClock?: boolean
  sink: StructuredAgentSessionEventSink
  /** Prevent later connections from revising this connection's frame rows. */
  acquisitionId?: string
  /** Keys restored lifecycle rows to the live identity; without it history restore skips them. */
  sessionId?: string
  /** Catch-up imports use turn-qualified identities without changing live/resume keys. */
  historyImport?: true
  now?: () => number
  bindPromptItemId?: (
    journalItemId: string,
    threadId: string,
    promptKey: string,
    turnId?: string | null
  ) => void
  clearPromptTurn?: (threadId: string, turnId: string) => void
  /** Use the journal row identity so replay computes the same settlement key. */
  onUserMessageEcho?: (clientMessageId: string, identity: AgentJournalItemIdentity) => void
  primaryThreadId?: () => string | null
  /** Submission origin for one exact client message still awaiting its echo. */
  dispatchEchoes?: CodexDispatchEchoes
  dispatchRequestOrigin?: (clientMessageId: string) => CodexDispatchRequestOrigin | null
  /** Armed send whose turn/start reply named this turn. */
  dispatchTurnOpener?: CodexDispatchEchoes['turnOpener']
  subagentExecutions?: CodexSubagentExecutions
  coalesceMs?: number
  maxRetainedBytes?: number
  schedule?: AgentSessionDeltaCoalescerDeps['schedule']
  /** Live sessions only: history import has no app-server to read an app's document from. */
  mcpApps?: CodexMcpAppCapture
  /** Called when a terminal failure classifies as notSignedIn (including retry-correlated frames). */
  onAuthFailure?: () => void
}

export type CodexJournalTranslator = {
  budgetSource?: () => BotBudgetSourceEvidence | null
  budgetSourceStartsAtZero?: (threadId: string) => void
  handle: (event: CodexStructuredSessionEvent) => CodexJournalTranslationAdmission
  /** The next primary turn carries this command and determines its end. */
  beginCommand: (command: StructuredAgentSessionCommandRun) => void
  /** The command was never taken. */
  forgetCommand: (turnId: string) => void
  /** The provider turn a Stop naming `turnId` interrupts; undefined while a command has none. */
  commandProviderTurnId: (turnId: string) => string | undefined
  cancelPrompt: (journalItemId: string) => CodexJournalTranslationAdmission
  tombstonePrompts: (
    settlementId: string,
    identities: readonly AgentJournalItemIdentity[]
  ) => CodexJournalTranslationAdmission
  resolvePrompt: (journalItemId: string) => void
  flush: () => void
  /** A kept agent's running turn: its messages, in order, keep the ordinals the live run gave them. */
  seedTurnOrdinals: (
    threadId: string,
    turnId: string,
    messageItemIds: readonly string[],
    restored?: RestoredCodexOrder
  ) => void
  /** Rows history import left running, by `codexTurnItemKey`. */
  seedSavedRows: (rows: ReadonlyMap<string, AgentJournalItemIdentity> | undefined) => void
  /** A kept agent's running items, from Codex's history: a replay from mid-item keeps their fields. */
  seedRunningItems: (
    threadId: string,
    turnId: string,
    items: readonly CodexThreadItem[],
    /** The row each already has, when its key isn't the live one (a history import's). */
    identities?: readonly (AgentJournalItemIdentity | undefined)[]
  ) => AgentJournalItemIdentity[]
  /** The output a kept command's row already saved, so what streams next continues after it. */
  seedRunningOutput: (threadId: string, itemId: string, output: AgentJournalBoundedPayload) => void
  /** A kept agent's turns as Codex reports them at reattach; a replay never reopens a finished one. */
  seedKeptTurns: (threadId: string, turns: readonly CodexKeptTurnState[]) => void
  /** Commands Codex no longer runs, whose exit no frame reported: their rows end interrupted. */
  settleGoneCommands: (
    owner: Pick<CodexSession, 'fence' | 'acquisitionGeneration'>,
    threadId: string,
    itemIds: readonly string[]
  ) => CodexJournalTranslationAdmission
  dispose: () => void
}

export type CodexKeptTurnState = {
  id: string
  running: boolean
  /** A running turn's saved start and opener, so its end keeps the turn's timing and prompt. */
  startedAt?: number
  requestOrigin?: CodexJournalRequestOrigin
}

export type CodexHistoryTranslator = {
  restoreThread: (
    threadId: string,
    thread: Record<string, unknown>
  ) => CodexJournalTranslationAdmission
  dispose: () => void
}

export type CodexJournalTranslationAdmission =
  | { accepted: true }
  | { accepted: false; reason: 'backpressure' | 'failed' | 'closed' | 'untranslated' }

export type CodexItemTranslation =
  | { handled: false }
  | {
      handled: true
      admission: CodexJournalTranslationAdmission
      dispatchEcho?: { clientMessageId: string; providerIdentity: AgentJournalItemIdentity }
    }

export const CODEX_JOURNAL_ADMITTED = { accepted: true } as const
