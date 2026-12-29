// Electron-free: shared by the orchestration reader thread and its client.
import type { ConnectorWorkerCandidates } from '../connector-workers/connector-worker-candidates'
import type {
  WorkerTerminalListPageReadArgs,
  WorkerTerminalListPageReadResult,
  WorkerTerminalListRow
} from '../worker-terminal/worker-terminal-list-page-read'
import type { WorkerCreatedWorktree } from '../worker-dispatch/worker-created-worktrees'
import type { BatchedDispatchWorkerRows } from '../dispatch-context/batch-worker-lineage'
import type {
  DispatchWorkerListing,
  DispatchWorkerSelector,
  WorkerLineageRows
} from '../dispatch-context/dispatch-worker-reads'
import type { CreatedDispatch } from '../dispatch-context/dispatches-created-by-any-read'
import type { WorkerAttentionInput } from '../worker-terminal/worker-terminal-attention-query'
import type { BotOrchestrationRawRows } from '../../../../workspaces/cleanup/scan/workspace-cleanup-bot-orchestration-queries'
import type {
  LinkedWorkerPrintEntry,
  PrintedRows
} from '../../../../bots/items/bot-items-linked-worker-print-reads'
import type { LinkedWorkerState } from '../../../../bots/items/bot-items-linked-worker-states'
import type { ServerOwnedWorkerRow } from '../../../../bots/work/bot-work-server-owned-worker-rows'
import type {
  readPeerWorkerReportPage,
  readConsumedWorkerReports
} from '../peer-runs/peer-worker-report-queries'
import type { InboxReplyArgs, InboxReplyPage } from '../messages/inbox-reply-read'
import type { readMailboxesHoldingMail } from '../messages/mailboxes-holding-mail'
import type {
  readAutomationRunsDailyOutcomes,
  readOrchestrationDailyOutcomes
} from '../telemetry/orchestration-outcomes-daily-read'
import type {
  readOwnerMessageArchiveBody,
  readOwnerMessageArchivePage,
  readOwnerMessageArchiveSources
} from '../owner-messages/owner-message-archive-reads'
import type { readUnreadProcessAskers } from '../owner-messages/answered-askers-read'

/** Each read the thread runs, by name, with its arguments and answer. */
export type OrchestrationReads = {
  peerWorkerReportPage: {
    args: Parameters<typeof readPeerWorkerReportPage>[1]
    value: ReturnType<typeof readPeerWorkerReportPage>
  }
  consumedWorkerReports: {
    args: Parameters<typeof readConsumedWorkerReports>[1]
    value: ReturnType<typeof readConsumedWorkerReports>
  }
  connectorWorkerCandidates: {
    args: { sessionIds: readonly string[]; now: number }
    value: ConnectorWorkerCandidates
  }
  workerTerminalListPage: {
    args: WorkerTerminalListPageReadArgs
    value: WorkerTerminalListPageReadResult
  }
  workerReportWaitRows: {
    args: { runId: string }
    value: WorkerTerminalListRow[][]
  }
  workerCreatedWorktrees: {
    args: { worktreeIds?: readonly string[] }
    value: Map<string, WorkerCreatedWorktree>
  }
  botOrchestrationRows: {
    args: { worktreeIds: readonly string[] }
    value: BotOrchestrationRawRows | null
  }
  dispatchesCreatedByAny: {
    args: {
      creators: { orcaSessionIds: readonly string[]; paneKeys: readonly string[] }
      recentLimit: number
    }
    value: CreatedDispatch[]
  }
  dispatchWorkerListing: {
    args: DispatchWorkerSelector & { now: number }
    value: DispatchWorkerListing
  }
  dispatchWorkerRows: {
    args: { dispatchIds: readonly string[]; structuredHandles?: readonly string[] }
    value: BatchedDispatchWorkerRows
  }
  workerLineageRows: {
    args: { dispatchIds: readonly string[] }
    value: WorkerLineageRows
  }
  serverOwnedWorkerRows: {
    args: { dispatchIds: readonly string[] }
    value: ServerOwnedWorkerRow[]
  }
  workerAttentionInputs: {
    args: { dispatchIds: readonly string[] }
    value: Map<string, WorkerAttentionInput>
  }
  linkedWorkerPrints: {
    args: { kept: readonly PrintedRows[] }
    value: Map<string, LinkedWorkerPrintEntry>
  }
  linkedWorkerReportsAndReasons: {
    args: { reportDispatchIds: readonly string[]; reasonDispatchIds: readonly string[] }
    value: {
      reports: Map<string, LinkedWorkerState['report']>
      reasons: Map<string, string>
    }
  }
  botItemCommentMail: {
    args: { messageId: string }
    value: { to_handle: string; read: number } | null
  }
  inboxReply: {
    args: InboxReplyArgs
    value: InboxReplyPage
  }
  mailboxesHoldingMail: {
    args: Parameters<typeof readMailboxesHoldingMail>[1]
    value: ReturnType<typeof readMailboxesHoldingMail>
  }
  orchestrationDailyOutcomes: {
    args: Parameters<typeof readOrchestrationDailyOutcomes>[1]
    value: ReturnType<typeof readOrchestrationDailyOutcomes>
  }
  automationRunsDailyOutcomes: {
    args: Parameters<typeof readAutomationRunsDailyOutcomes>[1]
    value: ReturnType<typeof readAutomationRunsDailyOutcomes>
  }
  ownerMessageArchivePage: {
    args: Parameters<typeof readOwnerMessageArchivePage>[1]
    value: ReturnType<typeof readOwnerMessageArchivePage>
  }
  ownerMessageArchiveBody: {
    args: Parameters<typeof readOwnerMessageArchiveBody>[1]
    value: ReturnType<typeof readOwnerMessageArchiveBody>
  }
  ownerMessageArchiveSources: {
    args: Record<string, never>
    value: ReturnType<typeof readOwnerMessageArchiveSources>
  }
  unreadProcessAskers: {
    args: Record<string, never>
    value: ReturnType<typeof readUnreadProcessAskers>
  }
}

export type OrchestrationReadName = keyof OrchestrationReads

export type OrchestrationReaderRequest = {
  [K in OrchestrationReadName]: {
    id: number
    /** The orchestration database file; main opens and migrates it first. */
    path: string
    read: K
    args: OrchestrationReads[K]['args']
  }
}[OrchestrationReadName]

export type OrchestrationReaderResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
