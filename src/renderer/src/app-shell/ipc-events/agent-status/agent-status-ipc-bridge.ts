import { dispatchSwitchFailure } from '@/components/terminal-pane/notifications/dispatch-terminal-notification'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { syncAgentHookCompletionNotificationsForStoreUpdate } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { registerAgentStatusListeners } from './agent-status-listeners'
import { useAppStore } from '@/store/index'
import { createAgentStatusPaneRoutingIndex } from '@/hooks/ipc-events/agent-status/agent-status-pane-routing-index'
import { createAgentStatusEventApplicator } from './agent-status-event-applicator'
import type {
  AgentStatusApplyResult,
  AgentStatusBatchContext,
  AgentStatusBatchEvent,
  PendingAgentStatusEvent
} from '@/hooks/ipc-events/agent-status/agent-status-bridge-types'
import { createMissedAgentPanes } from '@/hooks/ipc-events/agent-status/agent-status-missed-panes'
import { shouldRetryPendingAgentStatusesAfterStoreUpdate } from './agent-status-pending-retry-gate'

import {
  loadMigrationUnsupportedSnapshotIfCurrent,
  pruneMissingLocalRowsAfterReconnect,
  registerAgentStatusStartupSnapshot
} from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'

const PENDING_AGENT_STATUS_RETRY_MS = 100
const PENDING_AGENT_STATUS_TTL_MS = 15_000
const MAX_PENDING_AGENT_STATUS_EVENTS = 100
const LIVE_AGENT_STATUS_BURST_WINDOW_MS = 33

export type AgentStatusIpcBridge = {
  disposeAsyncState: () => void
  unsubscribeStore: () => void
}

export function registerAgentStatusIpcBridge(unsubs: (() => void)[]): AgentStatusIpcBridge {
  const pendingAgentStatusEvents: PendingAgentStatusEvent[] = []
  const transientClearWatermarkByConnectionId = new Map<string, number>()
  let disposed = false
  let pendingAgentStatusRetryTimer: ReturnType<typeof setTimeout> | null = null
  let isFlushingAgentStatuses = false
  const liveAgentStatusBurstQueue: AgentStatusIpcPayload[] = []
  let liveAgentStatusBurstTimer: ReturnType<typeof setTimeout> | null = null
  let lastLiveAgentStatusApplyAt = 0
  function schedulePendingAgentStatusFlush(): void {
    if (pendingAgentStatusRetryTimer !== null || pendingAgentStatusEvents.length === 0) {
      return
    }
    pendingAgentStatusRetryTimer = globalThis.setTimeout(() => {
      pendingAgentStatusRetryTimer = null
      flushPendingAgentStatuses()
    }, PENDING_AGENT_STATUS_RETRY_MS)
  }

  function enqueuePendingAgentStatus(
    data: AgentStatusIpcPayload,
    options?: { replay?: boolean }
  ): void {
    pendingAgentStatusEvents.push({
      data,
      firstSeenAt: Date.now(),
      replay: options?.replay === true
    })
    while (pendingAgentStatusEvents.length > MAX_PENDING_AGENT_STATUS_EVENTS) {
      missedPanes.note(pendingAgentStatusEvents.splice(0, 1))
    }
    schedulePendingAgentStatusFlush()
  }

  function flushPendingAgentStatuses(): void {
    // Why: guard re-entrancy — a subscriber firing mid-loop must not reprocess queued events the outer flush already owns.
    if (isFlushingAgentStatuses) {
      return
    }
    if (pendingAgentStatusEvents.length === 0) {
      return
    }
    isFlushingAgentStatuses = true
    try {
      const now = Date.now()
      const held = pendingAgentStatusEvents.splice(0)
      const isExpired = (event: PendingAgentStatusEvent): boolean =>
        now - event.firstSeenAt > PENDING_AGENT_STATUS_TTL_MS
      const candidates = held.filter((event) => !isExpired(event))
      missedPanes.note(held.filter(isExpired))
      let results: AgentStatusApplyResult[]
      try {
        results = applyAgentStatusBatch(
          candidates.map((event) => ({ data: event.data, replay: event.replay, retry: true }))
        )
      } catch (err) {
        // A throwing fold must requeue the spliced burst ahead of newer arrivals or every pane in it loses status.
        pendingAgentStatusEvents.unshift(...candidates)
        throw err
      }
      for (let index = 0; index < candidates.length; index += 1) {
        if (results[index] === 'pending') {
          pendingAgentStatusEvents.push(candidates[index])
        }
      }
      if (pendingAgentStatusEvents.length === 0 && pendingAgentStatusRetryTimer !== null) {
        globalThis.clearTimeout(pendingAgentStatusRetryTimer)
        pendingAgentStatusRetryTimer = null
      }
    } finally {
      isFlushingAgentStatuses = false
      schedulePendingAgentStatusFlush()
    }
  }

  const missedPanes = createMissedAgentPanes(
    pendingAgentStatusEvents,
    liveAgentStatusBurstQueue,
    applyAgentStatusBatch
  )
  const applyAgentStatus = createAgentStatusEventApplicator({
    pendingAgentStatusEvents,
    transientClearWatermarkByConnectionId,
    enqueuePendingAgentStatus,
    missedPanes
  })
  const startupSnapshot = registerAgentStatusStartupSnapshot()
  let snapshotRequestedForReadyWindow = false
  let snapshotRequestId = 0
  let lastBackendIncarnation: string | null = null
  let pendingReconnectPrune = false
  let livePaneKeysDuringReconnectPull: Set<string> | null = null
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
    const getSnapshot = window.api.agentStatus.getSnapshot
    if (typeof getSnapshot !== 'function') {
      pendingReconnectPrune = false
      startupSnapshot.settle()
      return
    }
    snapshotRequestedForReadyWindow = true
    const requestId = ++snapshotRequestId
    missedPanes.voidRead()
    const shouldPruneMissingLocal = pendingReconnectPrune
    pendingReconnectPrune = false
    const liveDuringPull = shouldPruneMissingLocal ? new Set<string>() : null
    livePaneKeysDuringReconnectPull = liveDuringPull
    void getSnapshot()
      .then((entries) => {
        if (disposed || requestId !== snapshotRequestId) {
          return
        }
        if (livePaneKeysDuringReconnectPull === liveDuringPull) {
          livePaneKeysDuringReconnectPull = null
        }
        const current = useAppStore.getState()
        if (!current.workspaceSessionReady) {
          return
        }
        applyAgentStatusBatch(entries.map((data) => ({ data, replay: true })))
        if (shouldPruneMissingLocal && liveDuringPull) {
          pruneMissingLocalRowsAfterReconnect(
            entries,
            liveDuringPull,
            pendingAgentStatusEvents,
            liveAgentStatusBurstQueue
          )
        }
        startupSnapshot.settle()
        loadMigrationUnsupportedSnapshotIfCurrent(
          () => !disposed && requestId === snapshotRequestId
        )
      })
      .catch((err) => {
        if (livePaneKeysDuringReconnectPull === liveDuringPull) {
          livePaneKeysDuringReconnectPull = null
        }
        if (!disposed && requestId === snapshotRequestId) {
          startupSnapshot.settle()
        }
        console.warn('[agent-status] failed to load startup snapshot:', err)
      })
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
      const results = events.map(({ data, replay, retry }) =>
        applyAgentStatus(data, { batch, replay, retry })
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

  const failures: Parameters<typeof dispatchSwitchFailure>[0][] = []
  const stopFailures = window.api.agentStatus.onSwitchFailure?.((failure) =>
    liveAgentStatusBurstTimer === null ? dispatchSwitchFailure(failure) : failures.push(failure)
  )
  if (stopFailures) {
    unsubs.push(stopFailures)
  }
  function flushLiveAgentStatusBurst(): void {
    const releases = failures.length ? failures.splice(0) : undefined
    liveAgentStatusBurstTimer = null
    lastLiveAgentStatusApplyAt = Date.now()
    // Why: splice before publishing — synchronous Zustand subscribers can enqueue the next burst.
    const batch = liveAgentStatusBurstQueue.splice(0)
    if (!applyLiveAgentStatusBatch(batch)) {
      lastLiveAgentStatusApplyAt = 0
    }
    releases?.forEach(dispatchSwitchFailure)
  }

  function enqueueLiveAgentStatus(data: AgentStatusIpcPayload): void {
    livePaneKeysDuringReconnectPull?.add(data.paneKey)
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
    applyLiveAgentStatusBatch,
    missedPanes,
    pendingAgentStatusEvents,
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
    // Why: the timer covers module-owned rekeys; unrelated store writes cannot change attribution and must not rebuild its routing index.
    if (
      pendingAgentStatusEvents.length > 0 &&
      shouldRetryPendingAgentStatusesAfterStoreUpdate(state, previousState)
    ) {
      flushPendingAgentStatuses()
    }
    missedPanes.onStoreUpdate(state, previousState)
    syncAgentHookCompletionNotificationsForStoreUpdate(state, previousState)
  })

  return {
    disposeAsyncState: () => {
      disposed = true
      startupSnapshot.dispose()
      missedPanes.dispose()
      snapshotRequestId += 1
      livePaneKeysDuringReconnectPull = null
      pendingReconnectPrune = false
      if (pendingAgentStatusRetryTimer !== null) {
        globalThis.clearTimeout(pendingAgentStatusRetryTimer)
      }
      pendingAgentStatusEvents.length = 0
      if (liveAgentStatusBurstTimer !== null) {
        globalThis.clearTimeout(liveAgentStatusBurstTimer)
        liveAgentStatusBurstTimer = null
      }
      failures.length = 0
      liveAgentStatusBurstQueue.length = 0
    },
    unsubscribeStore: unsubscribeAgentStatusStore
  }
}
