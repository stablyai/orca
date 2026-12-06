import { isConnectedRuntimeHostState } from '../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { WakaTimeStatusStreamEvent } from '../../../../shared/rpc-contract/wakatime/wakatime-params'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isWakaTimeMethodUnsupportedError } from './wakatime-host-client'
import {
  removeWakaTimeHostStatus,
  setWakaTimeHostStatusSnapshot,
  setWakaTimeHostStatusState
} from './wakatime-status-store'

const BASE_RETRY_DELAY_MS = 5_000
const MAX_RETRY_DELAY_MS = 60_000

type ActiveHostSubscription = {
  generation: number
  unsubscribe: (() => void) | null
  disposed: boolean
}

function isWakaTimeStatusStreamEvent(value: unknown): value is WakaTimeStatusStreamEvent {
  if (!value || typeof value !== 'object' || !('type' in value)) {
    return false
  }
  return value.type === 'ready' || value.type === 'status' || value.type === 'end'
}

/**
 * Keeps live WakaTime status snapshots synchronized for every connected remote Orca server.
 * Automatically subscribes on connect, retries transient errors with bounded backoff,
 * cleans up on disconnect, and excludes unsupported older hosts from automatic retries.
 */
export function startWakaTimeRemoteHostSync(): () => void {
  const activeSubscriptions = new Map<string, ActiveHostSubscription>()
  const unsupportedHosts = new Set<string>()
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const retryAttempts = new Map<string, number>()
  let generationCounter = 0
  let disposed = false

  const clearRetryTimer = (environmentId: string): void => {
    const timer = retryTimers.get(environmentId)
    if (timer) {
      clearTimeout(timer)
      retryTimers.delete(environmentId)
    }
  }

  const isHostStillConnected = (environmentId: string): boolean => {
    const entry = readRuntimeStatuses()[environmentId]
    return isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))
  }

  const stopHost = (environmentId: string, clearStatus: boolean): void => {
    clearRetryTimer(environmentId)
    retryAttempts.delete(environmentId)
    unsupportedHosts.delete(environmentId)
    const existing = activeSubscriptions.get(environmentId)
    if (existing) {
      existing.disposed = true
      existing.unsubscribe?.()
      existing.unsubscribe = null
      activeSubscriptions.delete(environmentId)
    }
    if (clearStatus) {
      removeWakaTimeHostStatus(environmentId)
    }
  }

  const scheduleRetry = (environmentId: string): void => {
    if (disposed || unsupportedHosts.has(environmentId) || retryTimers.has(environmentId)) {
      return
    }
    if (!isHostStillConnected(environmentId)) {
      return
    }
    const attempt = (retryAttempts.get(environmentId) ?? 0) + 1
    retryAttempts.set(environmentId, attempt)
    const delayMs = Math.min(
      MAX_RETRY_DELAY_MS,
      BASE_RETRY_DELAY_MS * 2 ** Math.min(attempt - 1, 4)
    )
    const timer = setTimeout(() => {
      retryTimers.delete(environmentId)
      if (
        !disposed &&
        !unsupportedHosts.has(environmentId) &&
        isHostStillConnected(environmentId)
      ) {
        startHost(environmentId)
      }
    }, delayMs)
    retryTimers.set(environmentId, timer)
  }

  const releaseSubAndHandleFailure = (
    environmentId: string,
    sub: ActiveHostSubscription,
    error: unknown
  ): void => {
    if (sub.disposed || disposed) {
      return
    }
    sub.disposed = true
    sub.unsubscribe?.()
    sub.unsubscribe = null
    if (activeSubscriptions.get(environmentId) === sub) {
      activeSubscriptions.delete(environmentId)
    }
    if (isWakaTimeMethodUnsupportedError(error)) {
      unsupportedHosts.add(environmentId)
      clearRetryTimer(environmentId)
      setWakaTimeHostStatusState(environmentId, { status: 'unsupported', snapshot: null })
      return
    }
    setWakaTimeHostStatusState(environmentId, { status: 'unavailable', snapshot: null })
    scheduleRetry(environmentId)
  }

  const startHost = (environmentId: string): void => {
    if (disposed || activeSubscriptions.has(environmentId) || unsupportedHosts.has(environmentId)) {
      return
    }
    clearRetryTimer(environmentId)
    const target = { kind: 'environment' as const, environmentId }
    const sub: ActiveHostSubscription = {
      generation: ++generationCounter,
      unsubscribe: null,
      disposed: false
    }
    activeSubscriptions.set(environmentId, sub)
    setWakaTimeHostStatusState(environmentId, { status: 'loading', snapshot: null })

    void subscribeRuntimeRpc(target, 'wakatime.subscribeStatus', undefined, {
      onEvent: (raw) => {
        if (sub.disposed || disposed || !isWakaTimeStatusStreamEvent(raw)) {
          return
        }
        if (raw.type === 'ready') {
          retryAttempts.delete(environmentId)
          if (raw.snapshot) {
            setWakaTimeHostStatusSnapshot(target, raw.snapshot)
          } else {
            setWakaTimeHostStatusState(environmentId, { status: 'unavailable', snapshot: null })
          }
          return
        }
        if (raw.type === 'status') {
          setWakaTimeHostStatusSnapshot(target, raw.snapshot)
        }
      },
      onError: (error) => {
        releaseSubAndHandleFailure(environmentId, sub, error)
      },
      onClose: () => {
        if (sub.disposed || disposed) {
          return
        }
        sub.disposed = true
        if (activeSubscriptions.get(environmentId) === sub) {
          activeSubscriptions.delete(environmentId)
        }
        if (isHostStillConnected(environmentId)) {
          scheduleRetry(environmentId)
        }
      }
    })
      .then((handle) => {
        if (sub.disposed || disposed) {
          handle.unsubscribe()
          return
        }
        sub.unsubscribe = handle.unsubscribe
      })
      .catch((error: unknown) => {
        releaseSubAndHandleFailure(environmentId, sub, error)
      })
  }

  const reconcile = (): void => {
    if (disposed) {
      return
    }
    const statuses = readRuntimeStatuses()
    const connectedIds = new Set<string>()
    for (const [environmentId, entry] of Object.entries(statuses)) {
      if (isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))) {
        connectedIds.add(environmentId)
      }
    }
    for (const environmentId of activeSubscriptions.keys()) {
      if (!connectedIds.has(environmentId)) {
        stopHost(environmentId, true)
      }
    }
    for (const environmentId of retryTimers.keys()) {
      if (!connectedIds.has(environmentId)) {
        stopHost(environmentId, true)
      }
    }
    for (const environmentId of unsupportedHosts) {
      if (!connectedIds.has(environmentId)) {
        stopHost(environmentId, true)
      }
    }
    for (const environmentId of connectedIds) {
      startHost(environmentId)
    }
  }

  const unsubscribeStatuses = appRuntimeStatusSubscriptions().subscribeStatuses(reconcile)
  reconcile()

  return () => {
    disposed = true
    unsubscribeStatuses()
    for (const environmentId of activeSubscriptions.keys()) {
      stopHost(environmentId, false)
    }
    for (const environmentId of retryTimers.keys()) {
      clearRetryTimer(environmentId)
    }
    retryAttempts.clear()
    unsupportedHosts.clear()
  }
}
