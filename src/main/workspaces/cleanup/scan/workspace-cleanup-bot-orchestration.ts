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
  type BotOrchestrationRawRows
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
    return botOrchestrationSnapshotOf(raw, { records: args.records, bots: args.readBots() })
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

export function botOrchestrationSnapshotOf(
  raw: BotOrchestrationRawRows | null,
  args: Pick<BotOrchestrationSnapshotArgs, 'bots' | 'records'>
): BotOrchestrationSnapshot {
  return {
    status: 'ok',
    byWorktreeId: raw ? aggregateBotOrchestrationRows(raw, args.bots, args.records) : new Map(),
    ...(raw ? { releasedChatPanes: releasedChatPanesOf(raw) } : {})
  }
}

function aggregateBotOrchestrationRows(
  raw: BotOrchestrationRawRows,
  bots: BotOrchestrationSnapshotArgs['bots'],
  records: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): Map<string, BotOrchestrationWorktreeEvidence> {
  const terminalOrigins = new Set<string>()
  const startedAtByOrigin = new Map<string, number>()
  const terminalOwners = new Set<string>()
  const handedOffDispatches = new Set<string>()
  const releasedWorktrees = new Set<string>()
  const heldWorktrees = new Set<string>()
  const heldDispatches = new Set<string>()

  for (const row of [...raw.worktreeTerminals, ...raw.dispatchTerminals]) {
    terminalOrigins.add(row.origin_dispatch_id)
    const startedAt = dispatchCompletionEpoch(row.created_at)
    const hostScope = readWorkerTerminalHostScope(row.host_scope).kind
    if (startedAt !== null && (hostScope === 'absent' || hostScope === 'local')) {
      startedAtByOrigin.set(
        row.origin_dispatch_id,
        Math.max(startedAtByOrigin.get(row.origin_dispatch_id) ?? 0, startedAt)
      )
    }
    terminalOwners.add(row.owner_dispatch_id)
    for (const prior of parseWorkerTerminalPriorOwnerIds(row.prior_owner_dispatch_ids) ?? []) {
      handedOffDispatches.add(prior)
    }
    if (row.release_state !== 'released') {
      if (!raw.unheldExternalTerminalIds.has(row.id)) {
        heldDispatches.add(row.owner_dispatch_id)
        if (row.worktree_id !== null) {
          heldWorktrees.add(row.worktree_id)
        }
      }
    } else if (row.worktree_id !== null) {
      releasedWorktrees.add(row.worktree_id)
    }
  }

  const botHomeKeys =
    'has' in bots
      ? bots
      : new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const isBotSession = (sessionId: string | null | undefined): boolean => {
    if (!sessionId || botHomeKeys.size === 0 || !records) {
      return false
    }
    const workspaceId = records.getRecord(sessionId)?.location.workspaceId
    return workspaceId !== undefined && botHomeKeys.has(workspaceId)
  }

  const worktreeState = new Map<
    string,
    {
      createdWorkerStartedAt: number | null
      botOwnedDispatch: boolean
      hasBotDispatch: boolean
      unsettledDispatch: boolean
      hasRemoteCoordinatorDispatch: boolean
      handles: Set<string>
    }
  >()
  const ensure = (worktreeId: string) => {
    let entry = worktreeState.get(worktreeId)
    if (!entry) {
      entry = {
        createdWorkerStartedAt: null,
        botOwnedDispatch: false,
        hasBotDispatch: false,
        unsettledDispatch: false,
        hasRemoteCoordinatorDispatch: false,
        handles: new Set<string>()
      }
      worktreeState.set(worktreeId, entry)
    }
    return entry
  }

  const remoteDispatchIds = new Set(raw.remoteAttachments.map((row) => row.dispatch_id))
  for (const row of [...raw.localDispatches, ...raw.remoteAttachments]) {
    const entry = ensure(row.worktree_id)
    const isRemote = remoteDispatchIds.has(row.dispatch_id)
    if (isRemote) {
      entry.hasRemoteCoordinatorDispatch = true
    }
    const needsCreatedEffect =
      !isRemote || (!terminalOwners.has(row.dispatch_id) && row.stage !== 'released')
    const createdEffect = needsCreatedEffect
      ? readCreatedWorktreeEffect(row.effects, row.worktree_id)
      : null
    const meta = raw.dispatchMetaById.get(row.dispatch_id)
    const startedAt =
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
            { origins: terminalOrigins, startedAtByOrigin }
          )
        : undefined
    const isBotCreator =
      meta !== undefined &&
      (meta.origin_ref?.startsWith('bot-item:') ||
        isBotSession(meta.creator_orca_session_id) ||
        isBotSession(meta.coordinator_orca_session_id))
    entry.hasBotDispatch ||= isBotCreator
    if (startedAt !== undefined) {
      if (entry.createdWorkerStartedAt === null || startedAt > entry.createdWorkerStartedAt) {
        entry.createdWorkerStartedAt = startedAt
        entry.botOwnedDispatch = isBotCreator
      } else if (startedAt === entry.createdWorkerStartedAt) {
        // Tie within the same second: fail closed if any newest creating dispatch is non-bot.
        entry.botOwnedDispatch &&= isBotCreator
      }
    }
    const handedOff = handedOffDispatches.has(row.dispatch_id)
    const dispatchHeld =
      heldDispatches.has(row.dispatch_id) ||
      !WORKER_SETTLED_STATE_SET.has(row.state) ||
      (!terminalOwners.has(row.dispatch_id) &&
        !handedOff &&
        (row.terminal_handle !== null || (createdEffect !== null && row.stage !== 'released'))) ||
      (meta !== undefined && !SETTLED_DISPATCH_CONTEXT_STATUSES.has(meta.status))
    entry.unsettledDispatch ||= dispatchHeld
    entry.handles.add(`dispatch:${row.dispatch_id}`)
    if (row.terminal_handle) {
      entry.handles.add(row.terminal_handle)
    }
    if (meta?.assignee_handle) {
      entry.handles.add(meta.assignee_handle)
    }
    if (meta?.assignee_orca_session_id && isOrcaSessionId(meta.assignee_orca_session_id)) {
      entry.handles.add(formatOrcaSessionAddress(meta.assignee_orca_session_id))
    }
  }
  for (const row of raw.worktreeTerminals) {
    if (row.worktree_id) {
      ensure(row.worktree_id)
    }
  }

  const result = new Map<string, BotOrchestrationWorktreeEvidence>()
  for (const [worktreeId, entry] of worktreeState) {
    const dispatchIds = [...(raw.dispatchIdsByWorktree.get(worktreeId) ?? [])]
    const hasActiveOrRetainedWorker = entry.unsettledDispatch || heldWorktrees.has(worktreeId)
    const settled =
      !hasActiveOrRetainedWorker &&
      (releasedWorktrees.has(worktreeId) || entry.createdWorkerStartedAt !== null)
    const hasPendingQuestion = dispatchIds.some((id) => raw.pendingQuestionDispatches.has(id))
    const hasUnreadReport =
      dispatchIds.some((id) => raw.unreadReportDispatches.has(id)) ||
      [...entry.handles].some((handle) => raw.unreadReportHandles.has(handle))
    result.set(worktreeId, {
      createdWorkerStartedAt: entry.createdWorkerStartedAt,
      botOwnedDispatch: entry.botOwnedDispatch,
      hasBotDispatch: entry.hasBotDispatch,
      settled,
      hasActiveOrRetainedWorker,
      hasPendingQuestion,
      hasUnreadReport,
      dispatchIds,
      hasRemoteCoordinatorDispatch: entry.hasRemoteCoordinatorDispatch
    })
  }
  return result
}
