import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type {
  MemorySnapshot,
  SessionMemory,
  UsageValues,
  WorktreeMemory
} from '../../shared/diagnostics/process-stats-types'
import { ORPHAN_WORKTREE_ID } from '../../shared/terminal/pty/orphan-worktree-id'
import { listRegisteredPtys } from './pty-registry'
import { collectHostMemory } from './host-memory'
import { readElectronAppMetrics } from './electron-app-metrics'
import { getLocalDaemonPid } from './local-daemon-pid'
import { orcaMemoryProvenance } from './orca-memory-completeness'
import { enumerateHostProcesses } from './host-process-index'
import { claimProcessTree, claimPtyProcessTrees } from './pty-process-trees'
import {
  agentRegistrationMark,
  hasAgentProcessRegistrations,
  listAgentProcessRoots,
  readAgentProcessChat
} from './agent-process-registry'
import type { ProcRow } from './process-index'
import { recordPairedReplyParts } from './memory-snapshot-paired-reply'
import {
  hasChatSeries,
  readWorkspaceHistory,
  recordWorkspaceMemorySeries
} from './workspace-memory-series'
import {
  createEmptyWorktreeMemoryBucket,
  pushAppMemoryHistory,
  readAppMemoryHistory,
  readMemoryHistory,
  createProjectGroupNameLookup,
  resolveWorktreeMemoryNames,
  type MemorySnapshotStore,
  type WorktreeMemoryBucket
} from './memory-snapshot-buckets'
import {
  clampMemoryMetric,
  emptyMemorySnapshot,
  optionalCommitField,
  snapshotCommitFields
} from './memory-snapshot-values'

export type { MemorySnapshotStore } from './memory-snapshot-buckets'
export { collectSubtree, parsePsOutput } from './process-index'

type HistoryIntent = { record: boolean }
let inflight: { promise: Promise<MemorySnapshot>; history: HistoryIntent } | null = null
let lastAccepted: MemorySnapshot | null = null

/** The newest snapshot a sweep produced, whoever asked for it. */
export function lastAcceptedMemorySnapshot(): MemorySnapshot | null {
  return lastAccepted
}

export function isMemorySnapshotInFlight(): boolean {
  return inflight !== null
}

/**
 * recordHistory false (status bar refreshes) adds no history point. A recording caller (the panel,
 * paired or diagnostics) that joins such a sweep before it records turns recording back on.
 */
export function collectSharedSnapshot(
  store: MemorySnapshotStore,
  recordHistory = true
): Promise<MemorySnapshot> {
  // Runtime callers share one process-wide store, so coalesced sweeps use the same data source.
  if (inflight) {
    inflight.history.record ||= recordHistory
    return inflight.promise
  }
  const history: HistoryIntent = { record: recordHistory }
  const promise = runSnapshot(store, history)
    .then((snapshot) => {
      lastAccepted = snapshot
      return snapshot
    })
    .catch((err: unknown) => {
      console.warn('[memory] snapshot failed', err)
      throw err
    })
    .finally(() => {
      inflight = null
    })
  inflight = { promise, history }
  return promise
}

/** Paired and diagnostics callers keep receiving an empty snapshot when a sweep fails. */
export async function collectMemorySnapshot(store: MemorySnapshotStore): Promise<MemorySnapshot> {
  return collectSharedSnapshot(store).catch(() => emptyMemorySnapshot())
}

/** The local Resources panel: a failed sweep rejects, so the panel and status bar keep their last sample instead of 0 MB. */
export function collectAcceptedMemorySnapshot(store: MemorySnapshotStore): Promise<MemorySnapshot> {
  return collectSharedSnapshot(store)
}

type RowTotals = { cpu: number; memory: number; privateMemory: number }

function sumRows(rows: readonly ProcRow[]): RowTotals {
  const totals = { cpu: 0, memory: 0, privateMemory: 0 }
  for (const row of rows) {
    totals.cpu += row.cpu
    totals.memory += row.memory
    totals.privateMemory += clampMemoryMetric(row.privateMemory)
  }
  return totals
}

function usageOf(totals: RowTotals, hasPrivateMemory: boolean): UsageValues {
  return {
    cpu: clampMemoryMetric(totals.cpu),
    memory: clampMemoryMetric(totals.memory),
    ...optionalCommitField(hasPrivateMemory, totals.privateMemory)
  }
}

function addUsage(target: RowTotals, usage: UsageValues): void {
  target.cpu += usage.cpu
  target.memory += usage.memory
  target.privateMemory += clampMemoryMetric(usage.privateMemory)
}

async function runSnapshot(
  store: MemorySnapshotStore,
  history: HistoryIntent
): Promise<MemorySnapshot> {
  const projectGroupName = createProjectGroupNameLookup(store)
  const agentMark = agentRegistrationMark()
  const daemonPid = getLocalDaemonPid()
  const [processIndex, host] = await Promise.all([
    enumerateHostProcesses({ withStartTimes: hasAgentProcessRegistrations() }),
    collectHostMemory()
  ])
  const { hasPrivateMemory } = processIndex
  const {
    app: appBuckets,
    browser: browserProcesses,
    hasBrowserProcesses,
    appComplete
  } = readElectronAppMetrics(getAppEnvironment(), processIndex, daemonPid)
  const claimed = new Set<number>()
  const ptyTrees = claimPtyProcessTrees(processIndex, listRegisteredPtys(), claimed)
  const agentTrees = listAgentProcessRoots(agentMark).map((root) => ({
    ...root,
    // An agent's tree outlives its starting process, so a reused parent PID is ruled out by start order.
    rows: claimProcessTree(processIndex, root.pid, claimed, true)
  }))

  const orphan = createEmptyWorktreeMemoryBucket(
    ORPHAN_WORKTREE_ID,
    'Unattributed terminals',
    ORPHAN_WORKTREE_ID,
    'Other'
  )
  const worktreeBuckets = new Map<string, WorktreeMemoryBucket>()
  const terminals: RowTotals = { cpu: 0, memory: 0, privateMemory: 0 }
  const bucketFor = (worktreeId: string): WorktreeMemoryBucket => {
    const existing = worktreeBuckets.get(worktreeId)
    if (existing) {
      return existing
    }
    const names = resolveWorktreeMemoryNames(worktreeId, store, projectGroupName)
    const bucket = createEmptyWorktreeMemoryBucket(
      worktreeId,
      names.worktreeName,
      names.repoId,
      names.repoName
    )
    worktreeBuckets.set(worktreeId, bucket)
    return bucket
  }

  // Per workspace, sessions whose pane key came from startup restore.
  const restoredSessionIds = new Map<string, Set<string>>()
  for (const { pty, rows } of ptyTrees) {
    // This machine's panel names a restored terminal by its pane before the pane mounts; paired replies don't carry it.
    const paneKey = pty.paneKey
    const restoredPaneKey = paneKey ? null : (pty.restoredPaneKey ?? null)
    let sessionCpu = 0
    let sessionMemory = 0
    let sessionPrivateMemory = 0
    for (const row of rows) {
      sessionCpu += row.cpu
      sessionMemory += row.memory
      sessionPrivateMemory += clampMemoryMetric(row.privateMemory)
    }
    const session: SessionMemory = {
      sessionId: pty.sessionId ?? pty.ptyId,
      paneKey: paneKey ?? restoredPaneKey,
      pid: pty.pid ?? 0,
      cpu: clampMemoryMetric(sessionCpu),
      memory: clampMemoryMetric(sessionMemory),
      ...optionalCommitField(hasPrivateMemory, sessionPrivateMemory)
    }
    const bucket = pty.worktreeId ? bucketFor(pty.worktreeId) : orphan
    if (restoredPaneKey) {
      const restored = restoredSessionIds.get(bucket.worktreeId) ?? new Set<string>()
      restored.add(session.sessionId)
      restoredSessionIds.set(bucket.worktreeId, restored)
    }
    bucket.cpu += session.cpu
    bucket.memory += session.memory
    bucket.privateMemory += clampMemoryMetric(session.privateMemory)
    bucket.sessions.push(session)
  }
  // Before chats are added, the buckets hold terminals alone.
  for (const bucket of worktreeBuckets.values()) {
    terminals.cpu += bucket.cpu
    terminals.memory += bucket.memory
    terminals.privateMemory += bucket.privateMemory
  }
  terminals.cpu += orphan.cpu
  terminals.memory += orphan.memory
  terminals.privateMemory += orphan.privateMemory

  const agents: RowTotals = { cpu: 0, memory: 0, privateMemory: 0 }
  // Terminal-only usage of workspaces that also have chats, as paired clients have always seen it.
  const terminalUsage = new Map<string, RowTotals>()
  let hasChatOnlyRows = false
  let hasChats = false
  for (const { agentSessionId, rows } of agentTrees) {
    const usage = usageOf(sumRows(rows), hasPrivateMemory)
    addUsage(agents, usage)
    const chat = agentSessionId === null ? null : readAgentProcessChat(agentSessionId)
    if (agentSessionId !== null && chat) {
      const bucket = bucketFor(chat.worktreeId)
      if (bucket.sessions.length === 0) {
        hasChatOnlyRows = true
      } else if (!terminalUsage.has(bucket.worktreeId)) {
        const { cpu, memory, privateMemory } = bucket
        terminalUsage.set(bucket.worktreeId, { cpu, memory, privateMemory })
      }
      hasChats = true
      addUsage(bucket, usage)
      const { cpu, memory } = usage
      ;(bucket.chats ??= []).push({
        agentSessionId,
        agent: chat.agent,
        name: chat.name,
        cpu,
        memory
      })
    }
  }

  const bucketList: WorktreeMemoryBucket[] = [...worktreeBuckets.values()]
  if (orphan.sessions.length > 0) {
    bucketList.push(orphan)
  }

  // Write before reading history to include this sample and refresh active-worktree retention.
  const now = Date.now()
  // Read after every await, so a recording caller that joined the sweep counts.
  const recordHistory = history.record
  if (recordHistory) {
    pushAppMemoryHistory(appBuckets.memory, now)
  }
  const terminalSeries = recordWorkspaceMemorySeries(
    bucketList,
    terminalUsage,
    now,
    hasChats,
    recordHistory
  )

  // Without chats or a chat series still drawn, every row draws its terminal history, as it always did.
  const historyOf = hasChats || hasChatSeries() ? readWorkspaceHistory : readMemoryHistory
  const worktrees: WorktreeMemory[] = bucketList.map(({ privateMemory, ...b }) => ({
    ...b,
    ...optionalCommitField(hasPrivateMemory, privateMemory),
    history: historyOf(b.worktreeId)
  }))
  // Rows holding restored pane keys, so a paired reply replaces only them.
  const restoredRows = restoredSessionIds.size
    ? bucketList.flatMap((bucket, index) =>
        restoredSessionIds.has(bucket.worktreeId) ? [index] : []
      )
    : []
  // With no agent process, restored pane key or chat series, this is the snapshot paired clients have always received.
  const asPaired =
    agentTrees.length === 0 && restoredSessionIds.size === 0 && terminalSeries.length === 0
  const agentProcesses = usageOf(agents, hasPrivateMemory)

  const snapshot: MemorySnapshot = {
    app: {
      ...appBuckets,
      ...orcaMemoryProvenance(appComplete, processIndex, daemonPid, now),
      history: readAppMemoryHistory()
    },
    worktrees,
    ...(asPaired ? {} : { agentProcesses }),
    ...(hasBrowserProcesses ? { browserProcesses } : {}),
    host,
    processMemoryMetric: processIndex.memoryMetric,
    ...snapshotCommitFields(
      hasPrivateMemory,
      clampMemoryMetric(appBuckets.privateMemory) +
        clampMemoryMetric(browserProcesses.privateMemory) +
        agents.privateMemory +
        terminals.privateMemory
    ),
    totalCpu: appBuckets.cpu + browserProcesses.cpu + agentProcesses.cpu + terminals.cpu,
    totalMemory:
      appBuckets.memory + browserProcesses.memory + agentProcesses.memory + terminals.memory,
    collectedAt: now
  }
  if (asPaired) {
    return snapshot
  }
  recordPairedReplyParts(snapshot, {
    rowsDiffer: hasChatOnlyRows || terminalSeries.length > 0 || restoredSessionIds.size > 0,
    hasChatOnlyRows,
    terminalSeries,
    hasPrivateMemory,
    readTerminalHistory: readMemoryHistory,
    restoredSessionIds,
    restoredRows,
    totals: {
      ...snapshotCommitFields(
        hasPrivateMemory,
        clampMemoryMetric(appBuckets.privateMemory) +
          clampMemoryMetric(browserProcesses.privateMemory) +
          terminals.privateMemory
      ),
      totalCpu: appBuckets.cpu + browserProcesses.cpu + terminals.cpu,
      totalMemory: appBuckets.memory + browserProcesses.memory + terminals.memory
    }
  })
  return snapshot
}
