import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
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

const MAX_CAPABILITY_PROBE_BACKOFF_MS = 60_000
const HEALTHY_STREAM_BACKOFF_RESET_MS = 10_000

async function waitForKnownLocalRuntimeCapabilities(
  isCurrent: () => boolean,
  registerCleanup: (cleanup: () => void) => void
): Promise<readonly RuntimeCapability[] | null> {
  const cached = readLocalRuntimeCapabilitiesOrUnknown()
  if (cached !== null) {
    return cached
  }
  await refreshLocalRuntimeCapabilities()
  if (!isCurrent()) {
    return null
  }
  const immediate = readLocalRuntimeCapabilitiesOrUnknown()
  if (immediate !== null) {
    return immediate
  }
  // A failed status probe means capabilities are unknown, not unsupported: retry with exponential backoff up to 60s (pausing while hidden) while also listening for any other probe to succeed.
  return new Promise<readonly RuntimeCapability[] | null>((resolve) => {
    let settled = false
    let retryAttempt = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let stopListening = (): void => {}
    const doc = typeof document === 'undefined' ? null : document
    const onVisibilityChange = (): void => {
      if (doc?.visibilityState !== 'hidden' && retryTimer === null) {
        scheduleProbeRetry()
      }
    }
    const finish = (capabilities: readonly RuntimeCapability[] | null): void => {
      if (settled) {
        return
      }
      settled = true
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
      stopListening()
      resolve(capabilities)
    }
    const scheduleProbeRetry = (): void => {
      if (settled || !isCurrent() || retryTimer !== null) {
        return
      }
      if (doc?.visibilityState === 'hidden') {
        return
      }
      const delay = Math.min(250 * 2 ** retryAttempt, MAX_CAPABILITY_PROBE_BACKOFF_MS)
      retryAttempt += 1
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (settled || !isCurrent()) {
          return
        }
        void refreshLocalRuntimeCapabilities().then(() => {
          if (!settled && isCurrent() && readLocalRuntimeCapabilitiesOrUnknown() === null) {
            scheduleProbeRetry()
          }
        })
      }, delay)
    }
    stopListening = subscribeLocalRuntimeCapabilitiesKnown((capabilities) => finish(capabilities))
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    registerCleanup(() => finish(null))
    const raced = readLocalRuntimeCapabilitiesOrUnknown()
    if (raced !== null) {
      finish(raced)
      return
    }
    scheduleProbeRetry()
  })
}

export async function startLocalStructuredSessionTabsSync(args: {
  isDisposed: () => boolean
  setUnsubscribe: (unsubscribe: () => void) => void
}): Promise<void> {
  const syncGeneration = localStructuredSessionGeneration()
  const isCurrent = (): boolean =>
    !args.isDisposed() && isCurrentLocalStructuredSessionGeneration(syncGeneration)
  let subscriptionGeneration = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let streamHealthySince: number | null = null
  let activeHandle: { unsubscribe: () => void } | null = null
  let stopCapabilityWait = (): void => {}
  const updateCoalescer = createSessionTabsStreamBatchCoalescer<
    RuntimeMobileSessionTabsResult & { type: 'snapshot' | 'updated'; removed?: true }
  >({
    apply: (frames) => {
      if (!isCurrent()) {
        return
      }
      applyStructuredSessionTabSnapshots(frames, undefined, STREAM_UPDATE)
    }
  })
  args.setUnsubscribe(() => {
    stopCapabilityWait()
    stopCapabilityWait = () => {}
    updateCoalescer.cancel()
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    activeHandle?.unsubscribe()
    activeHandle = null
  })
  const capabilities = await waitForKnownLocalRuntimeCapabilities(isCurrent, (cleanup) => {
    stopCapabilityWait = cleanup
  })
  stopCapabilityWait = () => {}
  if (!capabilities || !isCurrent()) {
    return
  }
  const supported = capabilities.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
  if (!supported) {
    // Older host without streaming structured-session support: fall back to a non-blocking one-shot restore.
    void restoreLocalStructuredSessionTabsOnce(syncGeneration).catch((error) =>
      console.warn('[structured-session-tabs] initial restore failed', error)
    )
    return
  }
  const scheduleSubscribeRetry = (): void => {
    if (!isCurrent() || reconnectTimer !== null) {
      return
    }
    if (
      streamHealthySince !== null &&
      Date.now() - streamHealthySince >= HEALTHY_STREAM_BACKOFF_RESET_MS
    ) {
      reconnectAttempt = 0
    }
    streamHealthySince = null
    const reconnectDelay = Math.min(250 * 2 ** reconnectAttempt, 5000)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!isCurrent()) {
        return
      }
      // subscribeAll opens with an authoritative census; skip a redundant full-fleet listAll round trip.
      void subscribeCurrent().catch((error) => {
        console.warn('[structured-session-tabs] resubscribe failed', error)
        scheduleSubscribeRetry()
      })
    }, reconnectDelay)
  }
  const subscribeCurrent = async (): Promise<void> => {
    if (!isCurrent()) {
      return
    }
    const generation = ++subscriptionGeneration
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
          updateCoalescer.cancel()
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
          streamHealthySince ??= Date.now()
          updateCoalescer.cancel()
          applyStructuredSessionTabSnapshots(event.snapshots, undefined, {
            ...REPAIR_DROPPED_EPOCHS,
            authoritative: event.authoritative === true
          })
          // Each subscription opens with one census: the host is reachable again.
          recheckUnconfirmedStructuredAgentLaunches(LOCAL_EXECUTION_HOST_ID)
        } else if (event.type === 'snapshot' || event.type === 'updated') {
          updateCoalescer.push(event)
        } else if (event.type === 'end' && generation === subscriptionGeneration) {
          updateCoalescer.flush()
          // Reattach with one refresh so a runtime-restart boundary cannot strand stale tabs.
          subscriptionGeneration += 1
          handle?.unsubscribe()
          if (activeHandle === handle) {
            activeHandle = null
          }
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer)
            reconnectTimer = null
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
  void subscribeCurrent().catch((error) => {
    console.warn('[structured-session-tabs] subscribe failed', error)
    scheduleSubscribeRetry()
  })
}
