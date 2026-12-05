import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  readLocalRuntimeCapabilityObservation,
  refreshLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from '../hosts/capabilities/local-runtime-capabilities'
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
import { createPendingWorkerChatPlacements } from './pending-worker-chat-placements'
import {
  applyStructuredSessionTabSnapshots,
  type StructuredSessionSnapshotApplyOptions
} from './snapshot-apply'
import { createSessionTabsStreamBatchCoalescer } from './session-tabs-stream-coalescer'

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

const MAX_CAPABILITY_OUTAGE_RETRIES = 7
const CAPABILITY_OUTAGE_MAX_BACKOFF_MS = 16_000
const RECONNECT_MAX_BACKOFF_MS = 5_000
const HEALTHY_CONNECTION_BACKOFF_RESET_MS = 60_000

export async function startLocalStructuredSessionTabsSync(args: {
  isDisposed: () => boolean
  setUnsubscribe: (unsubscribe: () => void) => void
}): Promise<void> {
  const syncGeneration = localStructuredSessionGeneration()
  const isCurrent = (): boolean =>
    !args.isDisposed() && isCurrentLocalStructuredSessionGeneration(syncGeneration)
  const placements = createPendingWorkerChatPlacements()
  const unsubscribePlacements = window.api.ui?.onPlaceWorkerChat?.((notice) => {
    placements.hold(notice)
  })
  let subscriptionGeneration = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let capabilityRetryCount = 0
  let connectedAt: number | null = null
  let activeHandle: { unsubscribe: () => void } | null = null
  let stopCapabilityWatch: (() => void) | null = null
  let stopFocusWatch: (() => void) | null = null
  let capabilitySupported = false
  let hasSubscribed = false
  const updateCoalescer = createSessionTabsStreamBatchCoalescer<
    RuntimeMobileSessionTabsResult & { type: 'snapshot' | 'updated'; removed?: true }
  >({
    apply: (frames) => {
      if (isCurrent()) {
        placements.applyUpdate(STREAM_UPDATE, (options) =>
          applyStructuredSessionTabSnapshots(frames, undefined, options)
        )
      }
    }
  })
  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }
  const clearCapabilityWatch = (): void => {
    stopCapabilityWatch?.()
    stopCapabilityWatch = null
    stopFocusWatch?.()
    stopFocusWatch = null
  }
  args.setUnsubscribe(() => {
    unsubscribePlacements?.()
    updateCoalescer.cancel()
    clearReconnectTimer()
    clearCapabilityWatch()
    activeHandle?.unsubscribe()
    activeHandle = null
  })
  const readCapabilitySupport = (): 'supported' | 'unsupported' | 'unknown' => {
    const observation = readLocalRuntimeCapabilityObservation()
    if (observation.state !== 'known') {
      return 'unknown'
    }
    clearCapabilityWatch()
    capabilitySupported = observation.capabilities.includes(
      STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
    )
    return capabilitySupported ? 'supported' : 'unsupported'
  }
  const resyncAndSubscribe = async (): Promise<void> => {
    if (!isCurrent()) {
      return
    }
    // Initial capability recovery lets subscribeAll's opening census populate tabs once without a duplicate listAll.
    if (hasSubscribed) {
      await refreshLocalStructuredSessionTabs(syncGeneration).catch((error) =>
        console.warn('[structured-session-tabs] resync failed', error)
      )
    }
    if (isCurrent()) {
      await subscribeCurrent().catch((error) => {
        console.warn('[structured-session-tabs] resubscribe failed', error)
        scheduleSubscribeRetry()
      })
    }
  }
  const watchCapabilitiesBecomingKnown = (): void => {
    if (stopCapabilityWatch || !isCurrent()) {
      return
    }
    stopCapabilityWatch = subscribeLocalRuntimeCapabilitiesKnown(() => {
      if (!isCurrent() || capabilitySupported) {
        clearCapabilityWatch()
        return
      }
      clearReconnectTimer()
      if (readCapabilitySupport() === 'supported') {
        reconnectAttempt = 0
        void resyncAndSubscribe()
      }
    })
  }
  const watchWindowFocusForCapabilityRecovery = (): void => {
    if (
      stopFocusWatch ||
      !isCurrent() ||
      typeof window === 'undefined' ||
      typeof window.addEventListener !== 'function'
    ) {
      return
    }
    const onFocus = (): void => {
      if (!isCurrent() || capabilitySupported) {
        clearCapabilityWatch()
        return
      }
      capabilityRetryCount = 0
      reconnectAttempt = 0
      scheduleSubscribeRetry()
    }
    window.addEventListener('focus', onFocus)
    stopFocusWatch = () => window.removeEventListener('focus', onFocus)
  }
  const scheduleSubscribeRetry = (): void => {
    if (!isCurrent() || reconnectTimer !== null) {
      return
    }
    if (!capabilitySupported) {
      watchCapabilitiesBecomingKnown()
      if (capabilityRetryCount >= MAX_CAPABILITY_OUTAGE_RETRIES) {
        watchWindowFocusForCapabilityRecovery()
        return
      }
      capabilityRetryCount += 1
    }
    const maxDelay = capabilitySupported
      ? RECONNECT_MAX_BACKOFF_MS
      : CAPABILITY_OUTAGE_MAX_BACKOFF_MS
    const reconnectDelay = Math.min(250 * 2 ** reconnectAttempt, maxDelay)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!isCurrent()) {
        return
      }
      void (async () => {
        if (!capabilitySupported) {
          clearCapabilityWatch()
          let support = readCapabilitySupport()
          if (support === 'unknown') {
            await refreshLocalRuntimeCapabilities()
            support = isCurrent() ? readCapabilitySupport() : 'unsupported'
          }
          if (support === 'unsupported') {
            return
          }
          if (support === 'unknown') {
            scheduleSubscribeRetry()
            return
          }
        }
        await resyncAndSubscribe()
      })()
    }, reconnectDelay)
  }
  const detachAndRetry = (handle: { unsubscribe: () => void } | null, flush: boolean): void => {
    if (flush) {
      updateCoalescer.flush()
    } else {
      updateCoalescer.cancel()
    }
    subscriptionGeneration += 1
    handle?.unsubscribe()
    if (activeHandle === handle) {
      activeHandle = null
    }
    clearReconnectTimer()
    if (connectedAt !== null && Date.now() - connectedAt >= HEALTHY_CONNECTION_BACKOFF_RESET_MS) {
      reconnectAttempt = 0
    }
    connectedAt = null
    scheduleSubscribeRetry()
  }
  const subscribeCurrent = async (): Promise<void> => {
    if (!isCurrent()) {
      return
    }
    const generation = ++subscriptionGeneration
    activeHandle?.unsubscribe()
    activeHandle = null
    updateCoalescer.cancel()
    let handle: { unsubscribe: () => void } | null = null
    handle = await window.api.runtime.subscribe(
      { method: 'session.tabs.subscribeAll', params: { scope: 'agent-sessions' } },
      (response) => {
        if (!isCurrent() || generation !== subscriptionGeneration) {
          return
        }
        if (!response.ok) {
          // Streaming errors can precede handle resolution; fence that generation and retry.
          detachAndRetry(handle, false)
          return
        }
        const event = response.result as SessionTabsEvent
        if (event.type === 'snapshots') {
          hasSubscribed = true
          connectedAt = Date.now()
          updateCoalescer.cancel()
          placements.applyCensus(
            { ...REPAIR_DROPPED_EPOCHS, authoritative: event.authoritative === true },
            (options) => applyStructuredSessionTabSnapshots(event.snapshots, undefined, options)
          )
          // Each subscription opens with one census: the host is reachable again.
          recheckUnconfirmedStructuredAgentLaunches(LOCAL_EXECUTION_HOST_ID)
        } else if (event.type === 'snapshot' || event.type === 'updated') {
          updateCoalescer.push(event)
        } else if (event.type === 'end' && generation === subscriptionGeneration) {
          // Reattach with one refresh so a runtime-restart boundary cannot strand stale tabs.
          detachAndRetry(handle, true)
        }
      }
    )
    if (!isCurrent() || generation !== subscriptionGeneration) {
      handle.unsubscribe()
    } else {
      activeHandle = handle
    }
  }
  await restoreLocalStructuredSessionTabsOnce(syncGeneration).catch((error) => {
    console.warn('[structured-session-tabs] initial restore failed', error)
  })
  if (!isCurrent()) {
    return
  }
  let support = readCapabilitySupport()
  if (support === 'unknown' && readLocalRuntimeCapabilityObservation().state !== 'unavailable') {
    await refreshLocalRuntimeCapabilities()
    support = isCurrent() ? readCapabilitySupport() : 'unsupported'
  }
  if (!isCurrent() || support === 'unsupported') {
    return
  }
  if (support === 'unknown') {
    scheduleSubscribeRetry()
    return
  }
  void subscribeCurrent().catch((error) => {
    console.warn('[structured-session-tabs] subscribe failed', error)
    scheduleSubscribeRetry()
  })
}
