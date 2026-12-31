// Aggregates strictly-indexed orchestration query rows into per-worktree bot provenance & holds.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import {
  SETTLED_DISPATCH_CONTEXT_STATUSES,
  WORKER_SETTLED_STATE_SET
} from '../../../runtime/orchestration/terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import { dispatchCompletionEpoch } from '../../../runtime/orchestration/db/dispatch-context/dispatch-completion-epoch'
import { parseWorkerTerminalPriorOwnerIds } from '../../../runtime/orchestration/db/pane-key-match'
import {
  readCreatedWorktreeEffect,
  resolveCreatedWorkerStartedAt
} from '../../../runtime/orchestration/terminal-authority/release/terminal-less-worker-release'
import { orchestrationReader } from '../../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { throwIfWorkspaceCleanupScanAborted } from './workspace-cleanup-scan-primitives'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { releasedChatPanesOf } from './workspace-cleanup-bot-open-agents'
import {
  queryBotOrchestrationRows,
  type BotOrchestrationRawRows,
  type DispatchMetaRow,
  type LocalDispatchRow,
  type RemoteAttachmentRow
} from './workspace-cleanup-bot-orchestration-queries'

export type BotOrchestrationWorktreeEvidence = {
  /** Newest local worker start timestamp that created this worktree; null when no local worker created it. */
  createdWorkerStartedAt: number | null
  /** True when a creating dispatch's creator/coordinator chat or origin belongs to a bot. */
  botOwnedDispatch: boolean
  /** True when every dispatch and terminal touching this worktree is settled and released. */
  settled: boolean
  /** Any unsettled dispatch or unreleased/retained terminal on this worktree (blocks general cleanup too). */
  hasActiveOrRetainedWorker: boolean
  /** True when any dispatch touching this worktree originated from a bot (even without creating the worktree). */
  hasBotDispatch?: boolean
  /** Any pending question_threads or remote_questions for a dispatch on this worktree. */
  hasPendingQuestion: boolean
  /** Any unread worker report/escalation/question or unacked federation relay for a dispatch on this worktree. */
  hasUnreadReport: boolean
  /** Every dispatch id that touched this worktree (used for bot-items lookup). */
  dispatchIds: string[]
  /** True when a remote coordinator owns a dispatch on this worktree (cross-host; fail-closed for bot auto-cleanup). */
  hasRemoteCoordinatorDispatch: boolean
}

export type BotOrchestrationSnapshot =
  | { status: 'absent' }
  | { status: 'unverified' }
  | {
      status: 'ok'
      byWorktreeId: ReadonlyMap<string, BotOrchestrationWorktreeEvidence>
      /** Release time by chat pane: a released chat worker's chat stays open but is finished. */
      releasedChatPanes?: ReadonlyMap<string, number>
    }

export function hasBotOrchestrationHold(
  evidence: BotOrchestrationWorktreeEvidence | undefined
): boolean {
  return !!(
    evidence?.hasActiveOrRetainedWorker ||
    evidence?.hasPendingQuestion ||
    evidence?.hasUnreadReport
  )
}

type BotOrchestrationSnapshotArgs = {
  getOrchestrationDb: () => OrchestrationDb | null
  worktreeIds: readonly string[]
  bots: readonly Pick<Bot, 'folderWorkspaceId'>[] | ReadonlySet<string>
  records?: AgentSessionRecordReader | null
}

/** Reads indexed orchestration facts ONLY for `worktreeIds`; fails closed (`unverified`) on any DB error. */
export function readBotOrchestrationSnapshot(
  args: BotOrchestrationSnapshotArgs
): BotOrchestrationSnapshot {
  const opened = openForBotOrchestrationSnapshot(args)
  if ('settled' in opened) {
    return opened.settled
  }
  try {
    return botOrchestrationSnapshotOf(queryBotOrchestrationRows(opened.db, args.worktreeIds), args)
  } catch (error) {
    console.warn('[workspace-cleanup] Orchestration query failed; holding candidates', error)
    return { status: 'unverified' }
  }
}

/** The same snapshot with its queries on the reader thread, for reads spanning many workspaces. */
export async function readBotOrchestrationSnapshotOffThread(
  args: Omit<BotOrchestrationSnapshotArgs, 'bots'> & {
    /** Called once the rows arrive; callers may return precomputed bot home keys for pass-level reuse. */
    readBots: () => BotOrchestrationSnapshotArgs['bots']
    signal?: AbortSignal
  }
): Promise<BotOrchestrationSnapshot> {
  throwIfWorkspaceCleanupScanAborted(args.signal)
  const opened = openForBotOrchestrationSnapshot(args)
  if ('settled' in opened) {
    return opened.settled
  }
  try {
    const raw = await orchestrationReader().read(
      opened.db,
      'botOrchestrationRows',
      { worktreeIds: args.worktreeIds },
      args.signal
    )
    return botOrchestrationSnapshotOf(raw, { ...args, bots: args.readBots() })
  } catch (error) {
    throwIfWorkspaceCleanupScanAborted(args.signal)
    console.warn('[workspace-cleanup] Orchestration query failed; holding candidates', error)
    return { status: 'unverified' }
  }
}

function openForBotOrchestrationSnapshot(
  args: Pick<BotOrchestrationSnapshotArgs, 'getOrchestrationDb' | 'worktreeIds'>
): { db: OrchestrationDb } | { settled: BotOrchestrationSnapshot } {
  let db: OrchestrationDb | null
  try {
    db = args.getOrchestrationDb()
  } catch (error) {
    console.warn('[workspace-cleanup] Orchestration database unreadable; holding candidates', error)
    return { settled: { status: 'unverified' } }
  }
  if (!db) {
    return { settled: { status: 'absent' } }
  }
  return args.worktreeIds.length === 0
    ? { settled: { status: 'ok', byWorktreeId: new Map() } }
    : { db }
}

function botOrchestrationSnapshotOf(
  raw: BotOrchestrationRawRows | null,
  args: BotOrchestrationSnapshotArgs
): BotOrchestrationSnapshot {
  return {
    status: 'ok',
    byWorktreeId: raw ? aggregateBotOrchestrationRows(raw, args.bots, args.records) : new Map(),
    ...(raw ? { releasedChatPanes: releasedChatPanesOf(raw) } : {})
  }
}

type WorkerTerminalFacts = {
  /** Dispatches that opened a terminal; `startedAtByOrigin` only has local ones with a readable time. */
  origins: Set<string>
  startedAtByOrigin: Map<string, number>
  owners: Set<string>
  /** Dispatches that passed their terminal on to a later one. */
  handedOffDispatches: Set<string>
  heldDispatches: Set<string>
  heldWorktrees: Set<string>
  releasedWorktrees: Set<string>
}

function readWorkerTerminalFacts(raw: BotOrchestrationRawRows): WorkerTerminalFacts {
  const facts: WorkerTerminalFacts = {
    origins: new Set(),
    startedAtByOrigin: new Map(),
    owners: new Set(),
    handedOffDispatches: new Set(),
    heldDispatches: new Set(),
    heldWorktrees: new Set(),
    releasedWorktrees: new Set()
  }
  for (const row of [...raw.worktreeTerminals, ...raw.dispatchTerminals]) {
    facts.origins.add(row.origin_dispatch_id)
    facts.owners.add(row.owner_dispatch_id)
    const startedAt = dispatchCompletionEpoch(row.created_at)
    const hostScope = readWorkerTerminalHostScope(row.host_scope).kind
    if (startedAt !== null && (hostScope === 'absent' || hostScope === 'local')) {
      facts.startedAtByOrigin.set(
        row.origin_dispatch_id,
        Math.max(facts.startedAtByOrigin.get(row.origin_dispatch_id) ?? 0, startedAt)
      )
    }
    for (const prior of parseWorkerTerminalPriorOwnerIds(row.prior_owner_dispatch_ids) ?? []) {
      facts.handedOffDispatches.add(prior)
    }
    if (row.release_state === 'released') {
      if (row.worktree_id !== null) {
        facts.releasedWorktrees.add(row.worktree_id)
      }
    } else if (!raw.unheldExternalTerminalIds.has(row.id)) {
      facts.heldDispatches.add(row.owner_dispatch_id)
      if (row.worktree_id !== null) {
        facts.heldWorktrees.add(row.worktree_id)
      }
    }
  }
  return facts
}

type DispatchFacts = {
  worktreeId: string
  isRemote: boolean
  isFromBot: boolean
  /** Start time of its worker, if that worker created the worktree on this machine. */
  creatorStartedAt: number | undefined
  /** Its work is unfinished, or its terminal still needs a release. */
  isHeld: boolean
  /** Names its reports can be sent from. */
  senderHandles: string[]
}

function readDispatchFacts(
  row: LocalDispatchRow | RemoteAttachmentRow,
  isRemote: boolean,
  meta: DispatchMetaRow | undefined,
  terminals: WorkerTerminalFacts,
  isBotSession: (sessionId: string | null) => boolean
): DispatchFacts {
  const ownsTerminal = terminals.owners.has(row.dispatch_id)
  // A remote dispatch only needs its effects for the hold below.
  const createdEffect =
    !isRemote || (!ownsTerminal && row.stage !== 'released')
      ? readCreatedWorktreeEffect(row.effects, row.worktree_id)
      : null
  const creatorStartedAt =
    !isRemote && createdEffect
      ? resolveCreatedWorkerStartedAt(
          {
            dispatch_id: row.dispatch_id,
            state: row.state,
            created_at: row.created_at,
            completed_at: meta?.completed_at ?? null,
            host_scope: meta?.host_scope ?? null,
            fallback_created_at: meta?.created_at ?? null
          },
          createdEffect,
          terminals
        )
      : undefined
  const hasUnrecordedTerminal =
    !ownsTerminal &&
    !terminals.handedOffDispatches.has(row.dispatch_id) &&
    (row.terminal_handle !== null || (createdEffect !== null && row.stage !== 'released'))
  const senderHandles = [`dispatch:${row.dispatch_id}`]
  if (row.terminal_handle) {
    senderHandles.push(row.terminal_handle)
  }
  if (meta?.assignee_handle) {
    senderHandles.push(meta.assignee_handle)
  }
  if (meta?.assignee_orca_session_id && isOrcaSessionId(meta.assignee_orca_session_id)) {
    senderHandles.push(formatOrcaSessionAddress(meta.assignee_orca_session_id))
  }
  return {
    worktreeId: row.worktree_id,
    isRemote,
    isFromBot:
      meta !== undefined &&
      (meta.origin_ref?.startsWith('bot-item:') ||
        isBotSession(meta.creator_orca_session_id) ||
        isBotSession(meta.coordinator_orca_session_id)),
    creatorStartedAt,
    isHeld:
      terminals.heldDispatches.has(row.dispatch_id) ||
      !WORKER_SETTLED_STATE_SET.has(row.state) ||
      hasUnrecordedTerminal ||
      (meta !== undefined && !SETTLED_DISPATCH_CONTEXT_STATUSES.has(meta.status)),
    senderHandles
  }
}

/** The newest worker that created the worktree decides whose it is. */
function newestWorktreeCreator(
  dispatches: readonly DispatchFacts[]
): Pick<BotOrchestrationWorktreeEvidence, 'createdWorkerStartedAt' | 'botOwnedDispatch'> {
  let newestAt: number | null = null
  for (const { creatorStartedAt } of dispatches) {
    if (creatorStartedAt !== undefined && (newestAt === null || creatorStartedAt > newestAt)) {
      newestAt = creatorStartedAt
    }
  }
  return {
    createdWorkerStartedAt: newestAt,
    // Timestamps can tie within a second: fail closed if any of the newest is not a bot's.
    botOwnedDispatch:
      newestAt !== null &&
      dispatches.every((dispatch) => dispatch.creatorStartedAt !== newestAt || dispatch.isFromBot)
  }
}

function worktreeEvidence(
  worktreeId: string,
  dispatches: readonly DispatchFacts[],
  terminals: WorkerTerminalFacts,
  raw: BotOrchestrationRawRows
): BotOrchestrationWorktreeEvidence {
  const dispatchIds = [...(raw.dispatchIdsByWorktree.get(worktreeId) ?? [])]
  const creator = newestWorktreeCreator(dispatches)
  const hasActiveOrRetainedWorker =
    dispatches.some((dispatch) => dispatch.isHeld) || terminals.heldWorktrees.has(worktreeId)
  return {
    ...creator,
    hasBotDispatch: dispatches.some((dispatch) => dispatch.isFromBot),
    settled:
      !hasActiveOrRetainedWorker &&
      (terminals.releasedWorktrees.has(worktreeId) || creator.createdWorkerStartedAt !== null),
    hasActiveOrRetainedWorker,
    hasPendingQuestion: dispatchIds.some((id) => raw.pendingQuestionDispatches.has(id)),
    hasUnreadReport:
      dispatchIds.some((id) => raw.unreadReportDispatches.has(id)) ||
      dispatches.some((dispatch) =>
        dispatch.senderHandles.some((handle) => raw.unreadReportHandles.has(handle))
      ),
    dispatchIds,
    hasRemoteCoordinatorDispatch: dispatches.some((dispatch) => dispatch.isRemote)
  }
}

function botSessionCheck(
  bots: BotOrchestrationSnapshotArgs['bots'],
  records: AgentSessionRecordReader | null
): (sessionId: string | null) => boolean {
  const botHomeKeys =
    'has' in bots
      ? bots
      : new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  return (sessionId) => {
    if (!sessionId || botHomeKeys.size === 0 || !records) {
      return false
    }
    const workspaceId = records.getRecord(sessionId)?.location.workspaceId
    return workspaceId !== undefined && botHomeKeys.has(workspaceId)
  }
}

function aggregateBotOrchestrationRows(
  raw: BotOrchestrationRawRows,
  bots: BotOrchestrationSnapshotArgs['bots'],
  records: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): Map<string, BotOrchestrationWorktreeEvidence> {
  const terminals = readWorkerTerminalFacts(raw)
  const isBotSession = botSessionCheck(bots, records)
  const remoteDispatchIds = new Set(raw.remoteAttachments.map((row) => row.dispatch_id))
  const dispatches = [...raw.localDispatches, ...raw.remoteAttachments].map((row) =>
    readDispatchFacts(
      row,
      remoteDispatchIds.has(row.dispatch_id),
      raw.dispatchMetaById.get(row.dispatch_id),
      terminals,
      isBotSession
    )
  )
  const dispatchesByWorktree = Map.groupBy(dispatches, (dispatch) => dispatch.worktreeId)
  for (const { worktree_id: worktreeId } of raw.worktreeTerminals) {
    if (worktreeId && !dispatchesByWorktree.has(worktreeId)) {
      dispatchesByWorktree.set(worktreeId, [])
    }
  }
  return new Map(
    [...dispatchesByWorktree].map(([worktreeId, worktreeDispatches]) => [
      worktreeId,
      worktreeEvidence(worktreeId, worktreeDispatches, terminals, raw)
    ])
  )
}
