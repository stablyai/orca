import type { WorkerChatPlacement } from '../../../../shared/orchestration/workers/worker-tab-placement'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { refreshLocalRuntimeCapabilities } from '../hosts/capabilities/local-runtime-capabilities'
import {
  isCurrentLocalStructuredSessionGeneration,
  localStructuredSessionGeneration
} from './inventory-generation-fence'
import {
  refreshLocalStructuredSessionTabs,
  restoreLocalStructuredSessionTabsOnce
} from './inventory-refresh'
import { recheckUnconfirmedStructuredAgentLaunches } from '../../lib/agent-session/launch/structured-agent-session-launch-unconfirmed-recheck'
import { scheduleRetiredEpochRepair } from './retired-epoch-repair'
import {
  applyStructuredSessionTabSnapshots,
  type StructuredSessionSnapshotApplyOptions
} from './snapshot-apply'

// Inject refresh to avoid a dependency cycle back from snapshot apply through repair.
const REPAIR_DROPPED_EPOCHS: StructuredSessionSnapshotApplyOptions = {
  onRetiredEpochDrop: (worktreeId, publicationEpoch) =>
    scheduleRetiredEpochRepair(worktreeId, publicationEpoch, (generation) =>
      refreshLocalStructuredSessionTabs(generation, { authoritative: true })
    )
}

const STREAM_UPDATE: StructuredSessionSnapshotApplyOptions = {
  ...REPAIR_DROPPED_EPOCHS,
  skipVersionOnlyRepeats: true
}

type SessionTabsEvent =
  | (RuntimeMobileSessionTabsResult & { type: 'snapshot' | 'updated' })
  | { type: 'snapshots'; snapshots: RuntimeMobileSessionTabsResult[]; authoritative?: boolean }
  | { type: 'end' }

export async function startLocalStructuredSessionTabsSync(args: {
  isDisposed: () => boolean
  setUnsubscribe: (unsubscribe: () => void) => void
}): Promise<void> {
  const syncGeneration = localStructuredSessionGeneration()
  const isCurrent = (): boolean =>
    !args.isDisposed() && isCurrentLocalStructuredSessionGeneration(syncGeneration)
  const capabilities = await refreshLocalRuntimeCapabilities()
  if (!isCurrent()) {
    return
  }
  const supported = capabilities.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
  await restoreLocalStructuredSessionTabsOnce(syncGeneration)
  if (!isCurrent()) {
    return
  }
  if (!supported) {
    return
  }
  const placements = new Map<string, WorkerChatPlacement>()
  const unsubscribePlacements = window.api.ui.onPlaceWorkerChat?.((notice) => {
    placements.set(notice.sessionId, notice)
  })
  let subscriptionGeneration = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let activeHandle: { unsubscribe: () => void } | null = null
  const scheduleSubscribeRetry = (): void => {
    if (!isCurrent() || reconnectTimer !== null) {
      return
    }
    const reconnectDelay = Math.min(250 * 2 ** reconnectAttempt, 5000)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void refreshLocalStructuredSessionTabs(syncGeneration)
        .catch((error) => console.warn('[structured-session-tabs] resync failed', error))
        .finally(() => {
          if (isCurrent()) {
            void subscribeCurrent().catch((error) => {
              console.warn('[structured-session-tabs] resubscribe failed', error)
              scheduleSubscribeRetry()
            })
          }
        })
    }, reconnectDelay)
  }
  const subscribeCurrent = async (): Promise<void> => {
    if (!isCurrent()) {
      return
    }
    const generation = ++subscriptionGeneration
    let handle: { unsubscribe: () => void } | null = null
    handle = await window.api.runtime.subscribe(
      { method: 'session.tabs.subscribeAll', params: { scope: 'agent-sessions' } },
      (response) => {
        if (!isCurrent() || generation !== subscriptionGeneration) {
          return
        }
        if (!response.ok) {
          // Streaming errors can precede handle resolution; fence that generation and retry.
          subscriptionGeneration += 1
          handle?.unsubscribe()
          if (activeHandle === handle) {
            activeHandle = null
          }
          scheduleSubscribeRetry()
          return
        }
        const event = response.result as SessionTabsEvent
        if (event.type === 'snapshots') {
          placements.clear()
          applyStructuredSessionTabSnapshots(event.snapshots, undefined, {
            ...REPAIR_DROPPED_EPOCHS,
            authoritative: event.authoritative === true
          })
          // Each subscription opens with one census: the host is reachable again.
          recheckUnconfirmedStructuredAgentLaunches(LOCAL_EXECUTION_HOST_ID)
        } else if (event.type === 'snapshot' || event.type === 'updated') {
          if (!placements.size) {
            applyStructuredSessionTabSnapshots([event], undefined, STREAM_UPDATE)
            return
          }
          const accepted: string[] = []
          applyStructuredSessionTabSnapshots([event], undefined, {
            ...STREAM_UPDATE,
            workerChatPlacements: placements,
            onAcceptedAgentSession: (_worktreeId, sessionId) => accepted.push(sessionId)
          })
          for (const sessionId of accepted) {
            placements.delete(sessionId)
          }
        } else if (event.type === 'end' && generation === subscriptionGeneration) {
          // Reattach with one refresh so a runtime-restart boundary cannot strand stale tabs.
          subscriptionGeneration += 1
          handle?.unsubscribe()
          if (activeHandle === handle) {
            activeHandle = null
          }
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer)
          }
          scheduleSubscribeRetry()
        }
      }
    )
    if (!isCurrent() || generation !== subscriptionGeneration) {
      handle.unsubscribe()
    } else {
      activeHandle = handle
    }
  }
  args.setUnsubscribe(() => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    unsubscribePlacements?.()
    placements.clear()
    activeHandle?.unsubscribe()
    activeHandle = null
  })
  void subscribeCurrent().catch((error) => {
    console.warn('[structured-session-tabs] subscribe failed', error)
    scheduleSubscribeRetry()
  })
}
