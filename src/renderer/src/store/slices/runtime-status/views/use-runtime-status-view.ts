import { useCallback, useSyncExternalStore } from 'react'
import { isDisconnectedRuntimeHostState } from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStateView, useAppViewExternalStore } from '../../../retained-views/app-state-view'
import { runtimeHostStatusEntry } from './runtime-status-subscriptions'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses as readStatuses,
  readRuntimeStatusesForView
} from './runtime-status-owner'

export {
  useAppStoreWithHostStatuses,
  useAppStoreWithHostStatusesWhen,
  useAppStateValueWithHostStatuses
} from './use-app-store-with-host-statuses'

const runtimeStatusSubscriptions = {
  getConnectionSnapshot: (environmentId: string | null) =>
    appRuntimeStatusSubscriptions().getConnectionSnapshot(environmentId),
  subscribeConnection: (environmentId: string | null, listener: () => void) =>
    appRuntimeStatusSubscriptions().subscribeConnection(environmentId, listener),
  getParkingSnapshot: () => appRuntimeStatusSubscriptions().getParkingSnapshot(),
  subscribeParking: (listener: () => void) =>
    appRuntimeStatusSubscriptions().subscribeParking(listener),
  subscribeEntry: (environmentId: string | null, listener: () => void) =>
    appRuntimeStatusSubscriptions().subscribeEntry(environmentId, listener),
  subscribeStatuses: (listener: () => void) =>
    appRuntimeStatusSubscriptions().subscribeStatuses(listener)
}

export function useRuntimeHostDisconnected(environmentId: string | null) {
  const subscribe = useCallback(
    (listener: () => void) =>
      runtimeStatusSubscriptions.subscribeConnection(environmentId, listener),
    [environmentId]
  )
  const getSnapshot = useCallback(
    () =>
      isDisconnectedRuntimeHostState(
        runtimeStatusSubscriptions.getConnectionSnapshot(environmentId)
      ),
    [environmentId]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Whether the host's full connection state is `connected`; checking, reconnecting and unavailable are not. */
export function useRuntimeHostConfirmedConnected(environmentId: string | null) {
  const subscribe = useCallback(
    (listener: () => void) =>
      runtimeStatusSubscriptions.subscribeConnection(environmentId, listener),
    [environmentId]
  )
  const getSnapshot = useCallback(
    () => runtimeStatusSubscriptions.getConnectionSnapshot(environmentId) === 'connected',
    [environmentId]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Every host's status; wakes on host status changes only. */
export function useRuntimeStatusByEnvironmentId(): ReturnType<typeof readStatuses> {
  return useSyncExternalStore(
    runtimeStatusSubscriptions.subscribeStatuses,
    readStatuses,
    readStatuses
  )
}

export function useRuntimeStatusesSelector<T>(
  select: (statuses: ReturnType<typeof readStatuses>) => T
): T {
  const read = useCallback(() => select(readStatuses()), [select])
  return useSyncExternalStore(runtimeStatusSubscriptions.subscribeStatuses, read, read)
}

/** A value from one host's status; wakes only when that host's entry changes. */
export function useRuntimeHostStatusSelector<T>(
  environmentId: string | null | undefined,
  select: (entry: RuntimeEnvironmentStatus | undefined) => T
): T {
  const id = environmentId ?? null
  const subscribe = useCallback(
    (listener: () => void) => runtimeStatusSubscriptions.subscribeEntry(id, listener),
    [id]
  )
  const read = useCallback(
    () => select(id === null ? undefined : runtimeHostStatusEntry(readStatuses(), id)),
    [id, select]
  )
  return useSyncExternalStore(subscribe, read, read)
}

/** useRuntimeHostStatusSelector for a retained-view surface: a retained view's status never changes. */
export function useRuntimeHostStatusViewSelector<T>(
  environmentId: string | null | undefined,
  select: (entry: RuntimeEnvironmentStatus | undefined) => T
): T {
  const store = useAppStateView()
  const id = environmentId ?? null
  const subscribe = useCallback(
    (listener: () => void) => runtimeStatusSubscriptions.subscribeEntry(id, listener),
    [id]
  )
  const read = useCallback(
    () =>
      select(
        id === null ? undefined : runtimeHostStatusEntry(readRuntimeStatusesForView(store), id)
      ),
    [store, id, select]
  )
  return useAppViewExternalStore(subscribe, read, read)
}

/** A stable value from every host's status, for a retained-view surface. */
export function useRuntimeStatusesViewSelector<T>(
  select: (statuses: ReturnType<typeof readStatuses>) => T
): T {
  const store = useAppStateView()
  const read = useCallback(() => select(readRuntimeStatusesForView(store)), [store, select])
  return useAppViewExternalStore(runtimeStatusSubscriptions.subscribeStatuses, read, read)
}

export function usePairedRuntimeParkingEnvironmentIds() {
  return useSyncExternalStore(
    runtimeStatusSubscriptions.subscribeParking,
    runtimeStatusSubscriptions.getParkingSnapshot,
    runtimeStatusSubscriptions.getParkingSnapshot
  )
}

export function subscribeRuntimeHostConnectionState(
  environmentId: string,
  listener: (state: ReturnType<typeof runtimeStatusSubscriptions.getConnectionSnapshot>) => void
): () => void {
  const update = () => listener(runtimeStatusSubscriptions.getConnectionSnapshot(environmentId))
  const unsubscribe = runtimeStatusSubscriptions.subscribeConnection(environmentId, update)
  update()
  return unsubscribe
}
