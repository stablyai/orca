import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  onAgentPaneAuthorityTransfer,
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
const READ_RETRY_DELAY_MS = 1_000
const MAX_CONSECUTIVE_READ_FAILURES = 3

type FullReadCallbacks = {
  onEntries: (
    entries: AgentStatusIpcPayload[],
    changed: ReadonlySet<string>,
    fullReadId: number
  ) => void
  onError: () => void
}

function buildOwnerReplyBatch(
  entries: readonly AgentStatusIpcPayload[],
  changed: ReadonlySet<string>,
  askedTabs: readonly string[] | null,
  burstQueue: readonly AgentStatusIpcPayload[],
  unloaded: ReturnType<typeof createUnloadedAgentPanes>,
  addPaneTabs: (paneKey: string, fallback?: string) => void
) {
  const changedKeys = changed.size > 0 ? new Set<string>() : null
  changed.forEach((key) => changedKeys?.add(key).add(resolveAgentPaneAuthorityKey(key)))
  const wasChanged = (paneKey: string): boolean =>
    Boolean(changedKeys?.has(paneKey) || changedKeys?.has(resolveAgentPaneAuthorityKey(paneKey)))
  const burstKeys = askedTabs === null && burstQueue.length > 0 ? new Set<string>() : null
  for (const queued of burstKeys ? burstQueue : []) {
    burstKeys?.add(queued.paneKey).add(resolveAgentPaneAuthorityKey(queued.paneKey))
  }
  const { takenByResolved, takenEntries } = unloaded.takeForRead(
    askedTabs,
    wasChanged,
    addPaneTabs,
    burstKeys
  )
  const now = Date.now()
  const batchEvents: AgentStatusBatchEvent[] = []
  const batchRecords: (UnloadedAgentStatusRecord | undefined)[] = []
  for (const row of entries) {
    if (wasChanged(row.paneKey)) {
      addPaneTabs(row.paneKey, row.tabId)
      continue
    }
    const record = takenByResolved.get(resolveAgentPaneAuthorityKey(row.paneKey))
    if (askedTabs !== null && !record) {
      continue
    }
    batchEvents.push({
      data: row,
      sawWorking: record?.sawWorking,
      replay: !(record?.announce === true && now - row.receivedAt <= ANNOUNCE_MAX_AGE_MS),
      ...(record?.authorityRestartId ? { authorityRestartId: record.authorityRestartId } : {})
    })
    batchRecords.push(record)
  }
  return { batchEvents, batchRecords, takenEntries }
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
  let fullReadId = 0
  let consecutiveFailures = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let failedFullRead: FullReadCallbacks | null = null
  let disposed = false

  const clearInFlight = (): void => {
    inFlight = false
    inFlightTabs = null
    changedDuringRead = null
  }
  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      globalThis.clearTimeout(retryTimer)
      retryTimer = null
    }
  }
  const addPaneTabs = (paneKey: string, fallback?: string): void => {
    for (const tabId of [
      paneKeyTabId(paneKey, fallback),
      paneKeyTabId(resolveAgentPaneAuthorityKey(paneKey))
    ]) {
      if (tabId) {
        due.add(tabId)
      }
    }
  }
  const applyReply = (
    entries: readonly AgentStatusIpcPayload[],
    changed: ReadonlySet<string>,
    askedTabs: readonly string[] | null
  ): void => {
    const { batchEvents, batchRecords, takenEntries } = buildOwnerReplyBatch(
      entries,
      changed,
      askedTabs,
      liveAgentStatusBurstQueue,
      unloaded,
      addPaneTabs
    )
    let results: AgentStatusApplyResult[]
    try {
      results = applyAgentStatusBatch(batchEvents)
    } catch (err) {
      unloaded.restore(takenEntries)
      throw err
    }
    for (let i = 0; i < results.length; i += 1) {
      if (results[i] === 'pending' && batchRecords[i]) {
        unloaded.note(batchEvents[i].data, batchRecords[i]!)
      }
    }
  }
  const flushDue = (): void => {
    if (disposed || inFlight || !useAppStore.getState().workspaceSessionReady) {
      return
    }
    if (failedFullRead) {
      const callbacks = failedFullRead
      failedFullRead = null
      runRead(null, callbacks)
      return
    }
    if (due.size === 0) {
      return
    }
    const queryTabs = new Set(due)
    due.clear()
    sourceTabIdsForAgentPaneAuthorityOwnerTabs(queryTabs).forEach((id) => queryTabs.add(id))
    runRead([...queryTabs])
  }
  const scheduleFlush = (): void => {
    if (flushScheduled || disposed || inFlight || (due.size === 0 && !failedFullRead)) {
      return
    }
    flushScheduled = true
    queueMicrotask(() => {
      flushScheduled = false
      flushDue()
    })
  }
  const runRead = (tabIds: string[] | null, onFull?: FullReadCallbacks): boolean => {
    const getSnapshot = window.api.agentStatus.getSnapshot
    if (typeof getSnapshot !== 'function') {
      return false
    }
    clearRetryTimer()
    if (tabIds === null) {
      failedFullRead = null
      inFlightTabs?.forEach((id) => due.add(id))
    }
    const requestId = ++snapshotRequestId
    const currentFullReadId = tabIds === null ? ++fullReadId : 0
    inFlight = true
    inFlightTabs = tabIds
    const changed = new Set<string>()
    changedDuringRead = changed
    void (tabIds ? getSnapshot({ tabIds }) : getSnapshot())
      .then((entries) => {
        if (disposed || requestId !== snapshotRequestId) {
          return
        }
        clearInFlight()
        if (!useAppStore.getState().workspaceSessionReady) {
          return
        }
        applyReply(entries, changed, tabIds)
        onFull?.onEntries(entries, changed, currentFullReadId)
        consecutiveFailures = 0
        if (due.size > 0 || failedFullRead) {
          scheduleFlush()
        }
      })
      .catch((err) => {
        if (!disposed && requestId === snapshotRequestId) {
          clearInFlight()
          if (tabIds) {
            tabIds.forEach((id) => due.add(id))
          } else if (onFull) {
            failedFullRead = onFull
          }
          onFull?.onError()
          consecutiveFailures += 1
          if (consecutiveFailures < MAX_CONSECUTIVE_READ_FAILURES && retryTimer === null) {
            retryTimer = globalThis.setTimeout(() => {
              retryTimer = null
              flushDue()
            }, READ_RETRY_DELAY_MS)
          }
        }
        console.warn('[agent-status] failed to load snapshot:', err)
      })
    return true
  }
  const unsubscribeAuthorityTransfer = onAgentPaneAuthorityTransfer((transfer) => {
    if (disposed || unloaded.size === 0) {
      return
    }
    const tabs = unloaded.collectDueTabsForTransfer(useAppStore.getState(), transfer)
    tabs.forEach((tabId) => due.add(tabId))
    if (tabs.size > 0) {
      scheduleFlush()
    }
  })
  return {
    noteUnloaded: unloaded.note,
    forgetPane: unloaded.forget,
    noteChanged: (paneKey: string, flushPending = false): void => {
      changedDuringRead?.add(paneKey)
      if (flushPending && (due.size > 0 || failedFullRead)) {
        scheduleFlush()
      }
    },
    startFullRead: (callbacks: FullReadCallbacks): boolean => runRead(null, callbacks),
    isCurrent: (id: number): boolean => !disposed && id === fullReadId,
    onStoreUpdate: (state: AppState, previous: AppState): void => {
      const added = unloaded.size > 0 ? unloaded.collectDueTabs(state, previous) : null
      added?.forEach((tabId) => due.add(tabId))
      if (
        (due.size > 0 || failedFullRead) &&
        ((added?.size ?? 0) > 0 ||
          state.tabsByWorktree !== previous.tabsByWorktree ||
          state.terminalLayoutsByTabId !== previous.terminalLayoutsByTabId)
      ) {
        scheduleFlush()
      }
    },
    dispose: (): void => {
      disposed = true
      unsubscribeAuthorityTransfer()
      clearRetryTimer()
      clearInFlight()
      snapshotRequestId += 1
      fullReadId += 1
      consecutiveFailures = 0
      failedFullRead = null
      unloaded.clear()
      due.clear()
    }
  }
}
