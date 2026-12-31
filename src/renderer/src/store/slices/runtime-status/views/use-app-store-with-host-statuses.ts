import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from '../../../index'
import type { AppState } from '../../../types'
import { useAppStateView, type AppStateView } from '../../../retained-views/app-state-view'
import { readRuntimeStatusesForView, type RuntimeStatuses } from './runtime-status-owner'
import { runtimeStatusSubscriptionsFor } from './runtime-status-subscriptions'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type HostStatusesSelector<T> = (state: AppState, statuses: RuntimeStatuses) => T
type Selection<T> = { value: T }

const liveAppStore = (): AppStateView => useAppStore

function useViewWithHostStatuses<T>(
  view: AppStateView,
  live: boolean,
  selector: HostStatusesSelector<T>,
  equality: (a: T, b: T) => boolean,
  disabledFallback?: { value: T }
): T {
  // One joined wake per publication from the owner, so a host write never notifies a reader twice.
  const subscribe = live ? runtimeStatusSubscriptionsFor(view).subscribeStore : subscribeToNothing
  // Why every read reruns the selector: like useAppStore, a render must see facts read outside the
  // store; one record per reader, updated in place, keeps an equal result without allocating.
  const selection = useRef<Selection<T> | null>(null)
  const frozen = useRef<{ view: AppStateView; value: T } | null>(null)
  // A stable callback, as useAppStore keeps one, so a render does not schedule a second check.
  const getSnapshot = useCallback((): T => {
    if (disabledFallback !== undefined) {
      return disabledFallback.value
    }
    if (!live) {
      if (frozen.current?.view === view) {
        return frozen.current.value
      }
      const next = selector(view.getState(), readRuntimeStatusesForView(view))
      const cached = selection.current
      const value = cached && equality(cached.value, next) ? cached.value : next
      selection.current = { value }
      frozen.current = { view, value }
      return value
    }
    const next = selector(view.getState(), readRuntimeStatusesForView(view))
    const cached = selection.current
    if (!cached) {
      selection.current = { value: next }
      return next
    }
    if (!equality(cached.value, next)) {
      cached.value = next
    }
    return cached.value
  }, [view, live, selector, equality, disabledFallback])
  // Release cached selections on commit so aborted concurrent renders never wipe committed refs.
  useEffect(() => {
    if (disabledFallback !== undefined) {
      selection.current = null
      frozen.current = null
    } else if (live) {
      frozen.current = null
    }
  }, [live, disabledFallback])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** useAppStore for a selector that also reads host statuses, which come from the host status owner. */
export function useAppStoreWithHostStatuses<T>(
  selector: HostStatusesSelector<T>,
  equality: (a: T, b: T) => boolean = Object.is
): T {
  return useViewWithHostStatuses(liveAppStore(), true, selector, equality)
}

/** Conditional variant: registers zero store or host-status listeners while `enabled` is false. */
export function useAppStoreWithHostStatusesWhen<T>(
  enabled: boolean,
  selector: HostStatusesSelector<T>,
  fallback: T,
  equality: (a: T, b: T) => boolean = Object.is
): T {
  const disabledFallback = useMemo(
    () => (enabled ? undefined : { value: fallback }),
    [enabled, fallback]
  )
  return useViewWithHostStatuses(liveAppStore(), enabled, selector, equality, disabledFallback)
}

/** useAppStateValue for that selector: a retained view reads the statuses frozen with it. */
export function useAppStateValueWithHostStatuses<T>(
  selector: HostStatusesSelector<T>,
  equality: (a: T, b: T) => boolean = Object.is
): T {
  const view = useAppStateView()
  return useViewWithHostStatuses(view, view === liveAppStore(), selector, equality)
}
