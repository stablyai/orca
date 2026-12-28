import { dispatchSwitchFailure } from '@/components/terminal-pane/notifications/dispatch-terminal-notification'
import { CLOSE_TERMINAL_PANE_EVENT } from '@/constants/terminal'
import {
  resolveLegacyWorkerTerminalRecoveryAction,
  rollbackLegacyWorkerTerminalSurfaceInStore
} from '@/lib/agent-session/resume/legacy-worker-terminal-recovery-event'
import { useAppStore } from '@/store/index'
import {
  forgetRefusedPaneResume,
  namesConversation
} from '@/lib/agent-session/resume/forget-refused-pane-resume'
import { resolveAgentPaneAuthorityKey } from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import { resolvePaneKey } from '@/lib/agent-status/ownership/agent-status-pane-ownership'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload,
  RefusedPaneResume
} from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  MissedAgentPanes,
  PendingAgentStatusEvent
} from '@/hooks/ipc-events/agent-status/agent-status-bridge-types'
import { noteTerminalWorkerRestartOffers } from '@/components/native-chat-recovery/offers/native-chat-resume-on-restart-store'
import { clearAgentHookCompletionCoordinator } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'

/** An already delivered event for the pane naming a refused conversation would restore it. */
function dropEventsRestoringRefused(
  paneKey: string,
  refused: RefusedPaneResume,
  queues: {
    pendingAgentStatusEvents: PendingAgentStatusEvent[]
    liveAgentStatusBurstQueue: AgentStatusIpcPayload[]
  }
): void {
  const restores = (event: AgentStatusIpcPayload): boolean =>
    !!refused.expectedStatus &&
    event.receivedAt <= refused.expectedStatus.receivedAt &&
    event.stateStartedAt === refused.expectedStatus.stateStartedAt &&
    resolveAgentPaneAuthorityKey(event.paneKey) === paneKey &&
    namesConversation(refused, { ...event, agent: event.agentType })
  const pending = queues.pendingAgentStatusEvents
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    if (restores(pending[index].data)) {
      pending.splice(index, 1)
    }
  }
  const burst = queues.liveAgentStatusBurstQueue
  for (let index = burst.length - 1; index >= 0; index -= 1) {
    if (restores(burst[index])) {
      burst.splice(index, 1)
    }
  }
}

export function registerAgentStatusListeners(args: {
  unsubs: (() => void)[]
  enqueueLiveAgentStatus: (data: AgentStatusIpcPayload) => void
  applyLiveAgentStatusBatch: (batch: readonly AgentStatusIpcPayload[]) => boolean
  missedPanes: MissedAgentPanes
  pendingAgentStatusEvents: PendingAgentStatusEvent[]
  transientClearWatermarkByConnectionId: Map<string, number>
  liveAgentStatusBurstQueue: AgentStatusIpcPayload[]
}): void {
  const {
    unsubs,
    enqueueLiveAgentStatus,
    applyLiveAgentStatusBatch,
    missedPanes,
    pendingAgentStatusEvents,
    transientClearWatermarkByConnectionId,
    liveAgentStatusBurstQueue
  } = args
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
  unsubs.push(
    window.api.agentStatus.onSet((data) => {
      enqueueLiveAgentStatus(data)
      // A successful stop can resolve before the ordinary burst timer; publish its handoff first.
      if (data.paneSleep) {
        drainQueuedLiveAgentStatusesForPane(data.paneKey)
      }
    })
  )
  const stopFailures = window.api.agentStatus.onSwitchFailure?.((failure) => {
    drainQueuedLiveAgentStatusesForPane(failure.paneKey)
    dispatchSwitchFailure(failure)
  })
  if (stopFailures) {
    unsubs.push(stopFailures)
  }
  const unsubscribeAgentStatusClear = window.api.agentStatus.onClear?.(
    (data: AgentStatusClearIpcPayload) => {
      if (typeof data !== 'object' || data === null) {
        return
      }
      if ('transient' in data && data.transient === true) {
        if (
          typeof data.connectionId !== 'string' ||
          data.connectionId.length === 0 ||
          !Number.isFinite(data.clearedAt)
        ) {
          return
        }
        const previousWatermark = transientClearWatermarkByConnectionId.get(data.connectionId) ?? -1
        const effectiveWatermark = Math.max(previousWatermark, data.clearedAt)
        transientClearWatermarkByConnectionId.set(data.connectionId, effectiveWatermark)
        for (let index = pendingAgentStatusEvents.length - 1; index >= 0; index -= 1) {
          const pending = pendingAgentStatusEvents[index].data
          if (
            !pending.paneSleep &&
            pending.connectionId === data.connectionId &&
            pending.receivedAt <= effectiveWatermark
          ) {
            pendingAgentStatusEvents.splice(index, 1)
          }
        }
        for (let index = liveAgentStatusBurstQueue.length - 1; index >= 0; index -= 1) {
          const queued = liveAgentStatusBurstQueue[index]
          if (
            !queued.paneSleep &&
            queued.connectionId === data.connectionId &&
            queued.receivedAt <= effectiveWatermark
          ) {
            liveAgentStatusBurstQueue.splice(index, 1)
          }
        }
        useAppStore.getState().clearTransientAgentStatuses(data.connectionId, effectiveWatermark)
        return
      }
      if (!('paneKey' in data) || typeof data.paneKey !== 'string') {
        return
      }
      if (data.refusedResume) {
        dropEventsRestoringRefused(data.paneKey, data.refusedResume, {
          pendingAgentStatusEvents,
          liveAgentStatusBurstQueue
        })
        forgetRefusedPaneResume(useAppStore.getState(), data.paneKey, data.refusedResume)
        return
      }
      // Why: preserve set→clear FIFO so a queued completion still survives pane teardown.
      if (liveAgentStatusBurstQueue.some((queued) => queued.paneKey === data.paneKey)) {
        drainQueuedLiveAgentStatusesForPane(data.paneKey)
      }
      for (let index = pendingAgentStatusEvents.length - 1; index >= 0; index -= 1) {
        if (pendingAgentStatusEvents[index].data.paneKey === data.paneKey) {
          pendingAgentStatusEvents.splice(index, 1)
        }
      }
      missedPanes.settled(data.paneKey)
      const store = useAppStore.getState()
      if (
        data.statusUnavailable !== true &&
        data.programStatusRemoved !== true &&
        !store.agentStatusByPaneKey.get(data.paneKey)?.paneSleep &&
        store.agentStatusByPaneKey.get(data.paneKey)?.state === 'done'
      ) {
        return
      }
      clearAgentHookCompletionCoordinator(data.paneKey)
      store.removeAgentStatus(data.paneKey)
    }
  )
  if (unsubscribeAgentStatusClear) {
    unsubs.push(unsubscribeAgentStatusClear)
  }
  const unsubscribeMigrationUnsupported = window.api.agentStatus.onMigrationUnsupported?.(
    (entry) => {
      const store = useAppStore.getState()
      if (!store.workspaceSessionReady) {
        return
      }
      if (entry.paneKey && resolvePaneKey(store, entry.paneKey).exists) {
        store.setMigrationUnsupportedPty(entry)
      }
    }
  )
  if (unsubscribeMigrationUnsupported) {
    unsubs.push(unsubscribeMigrationUnsupported)
  }
  const unsubscribeMigrationUnsupportedClear = window.api.agentStatus.onMigrationUnsupportedClear?.(
    ({ ptyId }) => {
      useAppStore.getState().clearMigrationUnsupportedPty(ptyId)
    }
  )
  if (unsubscribeMigrationUnsupportedClear) {
    unsubs.push(unsubscribeMigrationUnsupportedClear)
  }
  const unsubscribeLegacyWorkerTerminalRecovery =
    window.api.agentStatus.onLegacyWorkerTerminalRecovery?.((event) => {
      const action = resolveLegacyWorkerTerminalRecoveryAction(event)
      if (action.kind === 'rollback-surface') {
        window.dispatchEvent(new CustomEvent(CLOSE_TERMINAL_PANE_EVENT, { detail: action.detail }))
        rollbackLegacyWorkerTerminalSurfaceInStore(useAppStore.getState(), action.detail)
      } else if (action.kind === 'clear-sleeping') {
        useAppStore.getState().clearSleepingAgentSession(action.paneKey)
      }
    })
  if (unsubscribeLegacyWorkerTerminalRecovery) {
    unsubs.push(unsubscribeLegacyWorkerTerminalRecovery)
  }
  // A terminal worker a daemon crash or reboot took waits on a person: show it with the cut chats.
  const unsubscribeRestartOffers = window.api.agentStatus.onRestartOffersChanged?.(
    noteTerminalWorkerRestartOffers
  )
  if (unsubscribeRestartOffers) {
    unsubs.push(unsubscribeRestartOffers)
  }
  // A reload, a later window or a late mount missed the push: ask once what waits now.
  void window.api.agentStatus
    .hasRestartOffers?.()
    .then((offered) => offered && noteTerminalWorkerRestartOffers())
    .catch(() => undefined)
}
