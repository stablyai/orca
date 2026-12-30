// Window-wide owner of desktop overlay syncs for every frozen pure-client paired server,
// decoupled from live layout streams so refused, held, and cold-launch offline hosts keep syncing.

import type { AppState } from '@/store/types'
import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import {
  isColdStartFrozenPureClientEnv,
  listFrozenPureClientEnvs,
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import {
  registerPureClientOverlayHandlers,
  sendsPureClientOverlaysAtOnce
} from './pure-client-overlay-flush'

type OverlayPatchObserver = (patch: PureClientDesktopOverlayPatch) => void

type FrozenOverlayStore = {
  subscribe: (listener: (state: AppState) => void) => () => void
  getState: () => AppState
}

let activeOwnerCount = 0
const patchObserversByEnv = new Map<string, Set<OverlayPatchObserver>>()

export function hasFrozenPureClientOverlayOwner(): boolean {
  return activeOwnerCount > 0
}

export function registerFrozenOverlayPatchObserver(
  environmentId: string,
  observer: OverlayPatchObserver
): () => void {
  let observers = patchObserversByEnv.get(environmentId)
  if (!observers) {
    observers = new Set()
    patchObserversByEnv.set(environmentId, observers)
  }
  observers.add(observer)
  return () => {
    observers.delete(observer)
    if (observers.size === 0) {
      patchObserversByEnv.delete(environmentId)
    }
  }
}

export function installFrozenPureClientOverlayOwner(store: FrozenOverlayStore): () => void {
  activeOwnerCount += 1
  const entries = new Map<
    string,
    {
      readonly sync: ReturnType<typeof createPureClientDesktopOverlaySync>
      readonly unregister: () => void
    }
  >()
  const pendingEnvs = new Map<string, { readonly coldStart: boolean }>()

  const ensureEntry = (
    environmentId: string,
    state: AppState,
    coldStart: boolean,
    forceInitialSync: boolean
  ): void => {
    if (entries.has(environmentId)) {
      return
    }
    if (!shouldPersistWorkspaceSession(state)) {
      pendingEnvs.set(environmentId, { coldStart })
      return
    }
    pendingEnvs.delete(environmentId)
    const sync = createPureClientDesktopOverlaySync(environmentId, {
      ...(coldStart ? { initialState: state } : {}),
      sendPatch: (envId, patch) => {
        for (const observer of patchObserversByEnv.get(envId) ?? []) {
          observer(patch)
        }
        return window.api?.session?.savePureClientDesktopOverlay?.(envId, patch)
      }
    })
    const unregister = registerPureClientOverlayHandlers(environmentId, {
      flush: () => sync.flush(store.getState()),
      takeUnloadPatch: () => sync.takeUnloadPatch(store.getState())
    })
    entries.set(environmentId, { sync, unregister })
    if (!coldStart) {
      sync.sync(state, forceInitialSync)
    }
  }

  const removeEntry = (environmentId: string): void => {
    pendingEnvs.delete(environmentId)
    const entry = entries.get(environmentId)
    if (!entry) {
      return
    }
    entries.delete(environmentId)
    entry.unregister()
    entry.sync.dispose()
  }

  const unsubIpc =
    typeof window !== 'undefined'
      ? window.api?.session?.onPureClientFrozenChanged?.(({ environmentId, frozen }) => {
          setPureClientPartitionFrozen(environmentId, frozen)
        })
      : undefined

  for (const envId of listFrozenPureClientEnvs()) {
    ensureEntry(envId, store.getState(), isColdStartFrozenPureClientEnv(envId), false)
  }

  const unsubFrozen = onPureClientPartitionFrozenChanged((envId, frozen) => {
    if (frozen) {
      ensureEntry(envId, store.getState(), isColdStartFrozenPureClientEnv(envId), true)
    } else {
      removeEntry(envId)
    }
  })

  const unsubStore = store.subscribe((state) => {
    if ((entries.size === 0 && pendingEnvs.size === 0) || !shouldPersistWorkspaceSession(state)) {
      return
    }
    if (pendingEnvs.size > 0) {
      for (const [envId, { coldStart }] of pendingEnvs) {
        ensureEntry(envId, state, coldStart, false)
      }
    }
    const atOnce = sendsPureClientOverlaysAtOnce()
    for (const entry of entries.values()) {
      entry.sync.sync(state, atOnce)
    }
  })

  return () => {
    activeOwnerCount = Math.max(0, activeOwnerCount - 1)
    unsubIpc?.()
    unsubFrozen()
    unsubStore()
    pendingEnvs.clear()
    for (const entry of entries.values()) {
      entry.unregister()
      entry.sync.dispose()
    }
    entries.clear()
  }
}
