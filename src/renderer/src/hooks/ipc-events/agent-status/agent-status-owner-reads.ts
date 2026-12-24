import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { onScreenWorkspaceIds } from '@/attention/agent-auto-ack-targets'
import { MAX_LIVE_AGENT_STATUSES } from '@/store/slices/agent-status/live-status/agent-status-capacity-eviction'
import {
  resolveAgentPaneAuthorityKey,
  sourceTabIdsForAgentPaneAuthorityOwnerTabs
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import type {
  AgentStatusApplyResult,
  AgentStatusBatchEvent,
  UnloadedAgentStatusRecord
} from './agent-status-bridge-types'
import { createUnloadedAgentPanes, paneKeyTabId } from './agent-status-unloaded-panes'

const ANNOUNCE_MAX_AGE_MS = 15_000

type FullReadCallbacks = {
  onEntries: (
    entries: AgentStatusIpcPayload[],
    changed: ReadonlySet<string>,
    requestId: number
  ) => void
  onError: () => void
}

export function createAgentStatusOwnerReads(args: {
  applyAgentStatusBatch: (events: readonly AgentStatusBatchEvent[]) => AgentStatusApplyResult[]
  liveAgentStatusBurstQueue: readonly AgentStatusIpcPayload[]
}) {
  const { applyAgentStatusBatch, liveAgentStatusBurstQueue } = args
  const unloaded = createUnloadedAgentPanes()
  const due = new Set<string>()
  let changedDuringRead: Set<string> | null = null
  let inFlight = false
  let inFlightTabs: string[] | null = null
  let flushScheduled = false
  let snapshotRequestId = 0
  let disposed = false
  let seenCapacity = useAppStore.getState().agentStatusByPaneKey.size >= MAX_LIVE_AGENT_STATUSES

  const addPaneTabs = (paneKey: string, fallback?: string): void => {
    const first = paneKeyTabId(paneKey, fallback)
    const resolved = paneKeyTabId(resolveAgentPaneAuthorityKey(paneKey))
    if (first) {
      due.add(first)
    }
    if (resolved) {
      due.add(resolved)
    }
  }

  const applyReply = (
    entries: readonly AgentStatusIpcPayload[],
    changed: ReadonlySet<string>,
    askedTabs: readonly string[] | null
  ): void => {
    const changedKeys = changed.size > 0 ? new Set<string>() : null
    changed.forEach((key) => {
      changedKeys?.add(key)
      changedKeys?.add(resolveAgentPaneAuthorityKey(key))
    })
    const wasChanged = (paneKey: string): boolean =>
      Boolean(changedKeys?.has(paneKey) || changedKeys?.has(resolveAgentPaneAuthorityKey(paneKey)))
    const burstKeys =
      askedTabs === null && liveAgentStatusBurstQueue.length > 0 ? new Set<string>() : null
    if (burstKeys) {
      for (const queued of liveAgentStatusBurstQueue) {
        burstKeys.add(queued.paneKey)
        burstKeys.add(resolveAgentPaneAuthorityKey(queued.paneKey))
      }
    }
    const takenByResolved = unloaded.takeForRead(askedTabs, wasChanged, addPaneTabs, burstKeys)
    const now = Date.now()
    const batchEvents: AgentStatusBatchEvent[] = []
    const batchRecords: (UnloadedAgentStatusRecord | undefined)[] = []
    for (const row of entries) {
      if (wasChanged(row.paneKey)) {
        addPaneTabs(row.paneKey, row.tabId)
        continue
      }
      const record = takenByResolved.get(resolveAgentPaneAuthorityKey(row.paneKey))
      batchEvents.push({
        data: row,
        replay: !(record?.announce === true && now - row.receivedAt <= ANNOUNCE_MAX_AGE_MS),
        ...(record?.authorityRestartId ? { authorityRestartId: record.authorityRestartId } : {})
      })
      batchRecords.push(record)
    }
    const results = applyAgentStatusBatch(batchEvents)
    for (let i = 0; i < results.length; i += 1) {
      if (results[i] === 'pending' && batchRecords[i]) {
        unloaded.note(batchEvents[i].data, batchRecords[i]!)
      }
    }
  }

  const scheduleFlush = (): void => {
    if (flushScheduled || disposed || inFlight || due.size === 0) {
      return
    }
    flushScheduled = true
    queueMicrotask(() => {
      flushScheduled = false
      if (disposed || inFlight || due.size === 0 || !useAppStore.getState().workspaceSessionReady) {
        return
      }
      const queryTabs = new Set(due)
      due.clear()
      sourceTabIdsForAgentPaneAuthorityOwnerTabs(queryTabs).forEach((id) => queryTabs.add(id))
      runRead([...queryTabs])
    })
  }

  const runRead = (tabIds: string[] | null, onFull?: FullReadCallbacks): boolean => {
    const getSnapshot = window.api.agentStatus.getSnapshot
    if (typeof getSnapshot !== 'function') {
      return false
    }
    if (tabIds === null && inFlightTabs) {
      inFlightTabs.forEach((id) => due.add(id))
    }
    const requestId = ++snapshotRequestId
    inFlight = true
    inFlightTabs = tabIds
    const changed = new Set<string>()
    changedDuringRead = changed
    void (tabIds ? getSnapshot({ tabIds }) : getSnapshot())
      .then((entries) => {
        if (disposed || requestId !== snapshotRequestId) {
          return
        }
        inFlight = false
        inFlightTabs = null
        changedDuringRead = null
        if (!useAppStore.getState().workspaceSessionReady) {
          return
        }
        applyReply(entries, changed, tabIds)
        onFull?.onEntries(entries, changed, requestId)
        if (due.size > 0) {
          scheduleFlush()
        }
      })
      .catch((err) => {
        if (!disposed && requestId === snapshotRequestId) {
          inFlight = false
          changedDuringRead = null
          inFlightTabs?.forEach((id) => due.add(id))
          inFlightTabs = null
          onFull?.onError()
        }
        console.warn('[agent-status] failed to load snapshot:', err)
      })
    return true
  }

  return {
    noteUnloaded: unloaded.note,
    forgetPane: unloaded.forget,
    noteChanged: (paneKey: string, flushPending = false): void => {
      changedDuringRead?.add(paneKey)
      if (flushPending && due.size > 0) {
        scheduleFlush()
      }
    },
    startFullRead: (callbacks: FullReadCallbacks): boolean => runRead(null, callbacks),
    isCurrent: (requestId: number): boolean => !disposed && requestId === snapshotRequestId,
    onStoreUpdate: (state: AppState, previous: AppState): void => {
      seenCapacity ||= state.agentStatusByPaneKey.size >= MAX_LIVE_AGENT_STATUSES
      let added = false
      if (unloaded.size > 0) {
        for (const tabId of unloaded.collectDueTabs(state, previous)) {
          due.add(tabId)
          added = true
        }
      }
      if (seenCapacity) {
        const prevVisible = onScreenWorkspaceIds(previous)
        for (const workspaceId of onScreenWorkspaceIds(state)) {
          if (prevVisible.includes(workspaceId)) {
            continue
          }
          for (const tab of state.tabsByWorktree[workspaceId] ?? []) {
            if (
              state.agentStatusByPaneKey.projection.tabKeys(tab.id)[Symbol.iterator]().next().done
            ) {
              due.add(tab.id)
              added = true
            }
          }
        }
      }
      if (
        due.size > 0 &&
        (added ||
          state.tabsByWorktree !== previous.tabsByWorktree ||
          state.terminalLayoutsByTabId !== previous.terminalLayoutsByTabId)
      ) {
        scheduleFlush()
      }
    },
    dispose: (): void => {
      disposed = true
      snapshotRequestId += 1
      inFlight = false
      inFlightTabs = null
      changedDuringRead = null
      unloaded.clear()
      due.clear()
    }
  }
}
