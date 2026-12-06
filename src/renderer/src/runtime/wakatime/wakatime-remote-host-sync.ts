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
 * Automatically subscribes on connect, cleans up on disconnect, and marks older hosts unsupported.
 */
export function startWakaTimeRemoteHostSync(): () => void {
  const activeSubscriptions = new Map<string, ActiveHostSubscription>()
  let generationCounter = 0
  let disposed = false

  const stopHost = (environmentId: string, clearStatus: boolean): void => {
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

  const startHost = (environmentId: string): void => {
    if (disposed || activeSubscriptions.has(environmentId)) {
      return
    }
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
        if (sub.disposed || disposed) {
          return
        }
        if (isWakaTimeMethodUnsupportedError(error)) {
          setWakaTimeHostStatusState(environmentId, { status: 'unsupported', snapshot: null })
          return
        }
        setWakaTimeHostStatusState(environmentId, { status: 'unavailable', snapshot: null })
      },
      onClose: () => {
        if (sub.disposed || disposed) {
          return
        }
        if (activeSubscriptions.get(environmentId) === sub) {
          activeSubscriptions.delete(environmentId)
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
        if (sub.disposed || disposed) {
          return
        }
        if (isWakaTimeMethodUnsupportedError(error)) {
          setWakaTimeHostStatusState(environmentId, { status: 'unsupported', snapshot: null })
          return
        }
        setWakaTimeHostStatusState(environmentId, { status: 'unavailable', snapshot: null })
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
  }
}
