// The work record's shapes: what it reads from orchestration and workspaces.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { OrchestrationSessionWorkerState } from '#shared/orchestration-session-workers'
import type { BotWorkPullRequest } from '#shared/bots/work/bot-work-pull-request'
import type { BotWorkRemote } from './bot-work-ops'
import type { BotWorkAddress, BotWorkHost, BotWorkRow } from './bot-work-store'
import type { WorkerGuiTarget } from '#shared/orchestration/workers/worker-gui'

/** A row's worker as orchestration reads it now, at the newest Dispatch of its lineage. */
export type BotWorkWorker = {
  dispatchId: string
  taskId: string
  title: string
  /** What the Orca GUI shows for its tab/chat now; null when unknown or on a paired server. */
  guiLabel?: string | null
  guiTarget?: WorkerGuiTarget | null
  agent: string | null
  state: OrchestrationSessionWorkerState
  /** Its Dispatch is open but its agent waits, on its coordinator or an answer. */
  idle?: boolean
  waitsOnBackground?: boolean
  /** Its turn ended without a pending question or background wait. */
  turnEnded?: boolean
  phaseKey?: string
  progressNote?: string | null
  progressUpdatedAt?: number | null
  /** Its durable record says it was stopped or abandoned. */
  stopped: boolean
  /** Its start failed before any agent ran, as a lost or unknown start can turn out. */
  startFailed: boolean
  host: BotWorkHost
  /** The paired server's name, for a remote worker. */
  hostName: string | null
  worktreeId: string | null
  startedAt: number
  /** When it last finished; null while it runs or when unread. */
  settledAt: number | null
}

export type BotWorkWorkspace = {
  name: string
  /** Null on a detached HEAD. */
  branch: string | null
  head: string
  /** Its PR as the workspace's row shows it (the desktop's cached read); null when it shows none. */
  pullRequest: BotWorkPullRequest | null
}

/** A conversation turn of a bot: whose, and where it came from. */
export type BotTurnAddress = {
  botId: string
  address: BotWorkAddress
  /** The turn was asked in Orca, not through the conversation's connector. */
  askedInApp?: boolean
}

export type BotWorkWorkspaceReadOptions = {
  /** Only resolve full workspace metadata when the workspace can still contribute an open/draft PR
   *  (local disk deletion checks still run so gone worktrees close). */
  openPrOnly?: boolean
}

export type BotWorkRecordDeps = {
  /** This profile's store, answered by the bots DB worker. */
  store: () => BotWorkRemote
  /** Each Dispatch's worker, read in one batch; null when orchestration has no such Task or
   *  Dispatch, left out when that one can't be read. Throws when orchestration can't be read. */
  workers: (dispatchIds: readonly string[]) => Promise<ReadonlyMap<string, BotWorkWorker | null>>
  /** A workspace reader for one batch of rows, sharing its repo reads. Each read is 'gone' only with
   *  proof; null when it can't be told (an offline host, a remote server). */
  workspaces: () => (
    worker: BotWorkWorker,
    options?: BotWorkWorkspaceReadOptions
  ) => Promise<BotWorkWorkspace | 'gone' | null>
  /** What the conversation is called, from the message that started it; a chat, by its name. */
  conversationTitle: (address: BotWorkAddress) => string | null
  /** The conversation the message a bot session's turn was handed names; null for the owner's
   *  own words. */
  turnAddress: (
    sessionId: string,
    message: Pick<AgentJournalMessageItem, 'origin'>
  ) => Promise<BotTurnAddress | null>
  /** The session's Orca CLI command; the shared default when absent. */
  cliCommand?: (sessionId: string) => string
}

/** A live row as validated now: its worker, or null when that can't be read. */
export type BotWorkCheck = {
  row: BotWorkRow
  worker: BotWorkWorker | null
  workspace: BotWorkWorkspace | null
}
