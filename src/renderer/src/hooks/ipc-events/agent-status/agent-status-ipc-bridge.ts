import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { syncAgentHookCompletionNotificationsForStoreUpdate } from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { registerAgentStatusListeners } from './agent-status-listeners'
import { useAppStore } from '../../../store/index'
import { createAgentStatusPaneRoutingIndex } from './agent-status-pane-routing-index'
import { createAgentStatusEventApplicator } from './agent-status-event-applicator'
import type {
  AgentStatusApplyResult,
  AgentStatusBatchContext,
  AgentStatusBatchEvent
} from './agent-status-bridge-types'
import { createAgentStatusOwnerReads } from './agent-status-owner-reads'

import {
  loadMigrationUnsupportedSnapshotIfCurrent,
  pruneMissingLocalRowsAfterReconnect,
  registerAgentStatusStartupSnapshot
} from './agent-status-startup-snapshot'

const LIVE_AGENT_STATUS_BURST_WINDOW_MS = 33

export type AgentStatusIpcBridge = {
  disposeAsyncState: () => void
  unsubscribeStore: () => void
}

export function registerAgentStatusIpcBridge(unsubs: (() => void)[]): AgentStatusIpcBridge {
  const transientClearWatermarkByConnectionId = new Map<string, number>()
  let disposed = false
  const liveAgentStatusBurstQueue: AgentStatusIpcPayload[] = []
  let liveAgentStatusBurstTimer: ReturnType<typeof setTimeout> | null = null
  let lastLiveAgentStatusApplyAt = 0

  const ownerReads = createAgentStatusOwnerReads({
    applyAgentStatusBatch,
    liveAgentStatusBurstQueue
  })
  const applyAgentStatus = createAgentStatusEventApplicator({
    transientClearWatermarkByConnectionId,
    onUnloadedPane: ownerReads.noteUnloaded,
    onStatePushApplied: ownerReads.forgetPane
  })
  const startupSnapshot = registerAgentStatusStartupSnapshot()
  let snapshotRequestedForReadyWindow = false
  let lastBackendIncarnation: string | null = null
  let pendingReconnectPrune = false
  const requestAgentStatusSnapshotIfReady = (): void => {
    const store = useAppStore.getState()
    if (!store.workspaceSessionReady) {
      if (snapshotRequestedForReadyWindow) {
        startupSnapshot.reset()
      }
      snapshotRequestedForReadyWindow = false
      return
    }
    if (snapshotRequestedForReadyWindow) {
      return
    }
    const shouldPruneMissingLocal = pendingReconnectPrune
    pendingReconnectPrune = false
    const started = ownerReads.startFullRead({
      onEntries: (entries, changed, requestId) => {
        if (shouldPruneMissingLocal) {
          pruneMissingLocalRowsAfterReconnect(entries, changed, liveAgentStatusBurstQueue)
        }
        startupSnapshot.settle()
        loadMigrationUnsupportedSnapshotIfCurrent(() => ownerReads.isCurrent(requestId))
      },
      onError: () => {
        startupSnapshot.settle()
      }
    })
    if (!started) {
      startupSnapshot.settle()
      return
    }
    snapshotRequestedForReadyWindow = true
  }

  function applyAgentStatusBatch(
    events: readonly AgentStatusBatchEvent[]
  ): AgentStatusApplyResult[] {
    if (events.length === 0) {
      return []
    }
    return useAppStore.getState().transactAgentStatuses((transaction) => {
      const batch: AgentStatusBatchContext = {
        transaction,
        routingIndex: createAgentStatusPaneRoutingIndex(transaction.getState()),
        projectedTitlesByTabId: new Map(),
        tabTitlesByTabId: new Map(),
        notificationEffects: []
      }
      const results = events.map(({ data, replay, authorityRestartId, sawWorking }) =>
        applyAgentStatus(data, { batch, replay, authorityRestartId, sawWorking })
      )
      if (batch.tabTitlesByTabId.size > 0) {
        transaction.afterCommit(() => {
          useAppStore
            .getState()
            .updateTabTitles(
              [...batch.tabTitlesByTabId].map(([tabId, title]) => ({ tabId, title }))
            )
        })
      }
      for (const effect of batch.notificationEffects) {
        transaction.afterCommit(effect)
      }
      return results
    })
  }

  function applyLiveAgentStatusBatch(batch: readonly AgentStatusIpcPayload[]): boolean {
    return applyAgentStatusBatch(batch.map((data) => ({ data }))).some(
      (result) => result === 'applied'
    )
  }

  function flushLiveAgentStatusBurst(): void {
    liveAgentStatusBurstTimer = null
    lastLiveAgentStatusApplyAt = Date.now()
    // Why: splice before publishing — synchronous Zustand subscribers can enqueue the next burst.
    const batch = liveAgentStatusBurstQueue.splice(0)
    if (!applyLiveAgentStatusBatch(batch)) {
      lastLiveAgentStatusApplyAt = 0
    }
  }

  function drainQueuedLiveAgentStatusesForPane(paneKey: string): void {
    const queuedForPane: AgentStatusIpcPayload[] = []
    const remaining: AgentStatusIpcPayload[] = []
    for (const queued of liveAgentStatusBurstQueue) {
      if (queued.paneKey === paneKey) {
        queuedForPane.push(queued)
      } else {
        remaining.push(queued)
      }
    }
    liveAgentStatusBurstQueue.length = 0
    liveAgentStatusBurstQueue.push(...remaining)
    applyLiveAgentStatusBatch(queuedForPane)
  }

  function enqueueLiveAgentStatus(data: AgentStatusIpcPayload): void {
    ownerReads.noteChanged(data.paneKey, true)
    const now = Date.now()
    if (
      liveAgentStatusBurstTimer === null &&
      now - lastLiveAgentStatusApplyAt >= LIVE_AGENT_STATUS_BURST_WINDOW_MS
    ) {
      lastLiveAgentStatusApplyAt = now
      // Only applied events incur burst latency; dropped/pending leading edges must leave successors immediate.
      if (applyAgentStatus(data) !== 'applied') {
        lastLiveAgentStatusApplyAt = 0
      }
      return
    }
    liveAgentStatusBurstQueue.push(data)
    if (liveAgentStatusBurstTimer === null) {
      liveAgentStatusBurstTimer = globalThis.setTimeout(
        flushLiveAgentStatusBurst,
        LIVE_AGENT_STATUS_BURST_WINDOW_MS
      )
    }
  }

  registerAgentStatusListeners({
    unsubs,
    enqueueLiveAgentStatus,
    drainQueuedLiveAgentStatusesForPane,
    onClearChanged: (paneKey) => ownerReads.noteChanged(paneKey),
    forgetUnloadedPane: ownerReads.forgetPane,
    transientClearWatermarkByConnectionId,
    liveAgentStatusBurstQueue
  })
  const unsubscribeBackendReady = window.api.agentStatus.onBackendReady?.((incarnation) => {
    if (disposed || !incarnation || incarnation === lastBackendIncarnation) {
      return
    }
    lastBackendIncarnation = incarnation
    pendingReconnectPrune = true
    snapshotRequestedForReadyWindow = false
    startupSnapshot.reset()
    requestAgentStatusSnapshotIfReady()
  })
  if (unsubscribeBackendReady) {
    unsubs.push(unsubscribeBackendReady)
  }

  // Pull main’s durable snapshot after tabs are ready so early pushes can be ignored without buffering.
  requestAgentStatusSnapshotIfReady()
  const unsubscribeAgentStatusStore = useAppStore.subscribe((state, previousState) => {
    requestAgentStatusSnapshotIfReady()
    ownerReads.onStoreUpdate(state, previousState)
    syncAgentHookCompletionNotificationsForStoreUpdate(state, previousState)
  })

  return {
    disposeAsyncState: () => {
      disposed = true
      startupSnapshot.dispose()
      ownerReads.dispose()
      pendingReconnectPrune = false
      if (liveAgentStatusBurstTimer !== null) {
        globalThis.clearTimeout(liveAgentStatusBurstTimer)
        liveAgentStatusBurstTimer = null
      }
      liveAgentStatusBurstQueue.length = 0
    },
    unsubscribeStore: unsubscribeAgentStatusStore
  }
}
