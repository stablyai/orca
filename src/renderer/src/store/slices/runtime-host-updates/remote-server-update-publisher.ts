import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  inspectRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { pairingRevisionOf } from '../runtime-status/runtime-environment-peer-replacement'
import { reconcileObservedRemoteServerUpdate } from './remote-server-update-reconcile'
import { createRemoteServerUpdateTransport } from './remote-server-update-transport'
import {
  offlineResultsForUnchecked,
  withoutOwnedPlaceholders,
  type CheckItem,
  type FencedEntry,
  type WriteFence
} from './remote-server-update-check-items'
import {
  createRemoteServerUpdateWriteOrder,
  findRemoteServerPairingChanges,
  isRemoteServerUpdateStale,
  remoteServersToRecheck
} from './remote-server-update-write-order'

// Results landing within this window of each other share one store write (each write copies the map).
const CHECK_PUBLISH_WINDOW_MS = 100

function scheduleFlushWindow(callback: () => void): () => void {
  const id = (window.setTimeout ?? globalThis.setTimeout)(callback, CHECK_PUBLISH_WINDOW_MS)
  return () => (window.clearTimeout ?? globalThis.clearTimeout)(id)
}

export type { CheckItem, FencedEntry, WriteFence } from './remote-server-update-check-items'
export type CheckRun = {
  keepOnOffline: boolean
  checkOptions?: UpdateCheckOptions
  preserveFailureDetails?: boolean
  /** Foreground passes remove owned checking placeholders and rethrow prerequisite errors. */
  rethrowPrerequisiteError?: boolean
  onPublished?: (published: readonly FencedEntry[]) => void
}

/** Who may write a server's update entry: the newest claim, for a listed server, same pairing. */
export function createRemoteServerUpdatePublisher(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  store: StoreApi<AppState>
) {
  const writes = createRemoteServerUpdateWriteOrder()
  let pairingsCatalog: readonly PublicKnownRuntimeEnvironment[] | null = null
  let pairings = new Map<string, number | null>()
  const pairingOf = (state: AppState, environmentId: string): number | null => {
    if (state.runtimeEnvironments !== pairingsCatalog) {
      pairingsCatalog = state.runtimeEnvironments
      pairings = new Map(pairingsCatalog.map((env) => [env.id, pairingRevisionOf(env)]))
    }
    return pairings.get(environmentId) ?? null
  }
  const mayPublish = (state: AppState, environmentId: string, fence: WriteFence): boolean =>
    writes.isLatest(environmentId, fence.claim) &&
    state.remoteServerUpdates.has(environmentId) &&
    pairingOf(state, environmentId) === fence.pairing
  const api = {
    writes,
    pairingOf,
    mayPublish,
    /** A transport that main binds to the fence's pairing and that stops once the fence is lost. */
    transportFor: (environmentId: string, fence: WriteFence) =>
      createRemoteServerUpdateTransport({
        pairingRevision: fence.pairing,
        isCurrent: () => mayPublish(get(), environmentId, fence)
      }),
    /**
     * Publishes, in one write, each result whose fence still holds, and returns those that changed
     * the entry; a no-op notifies no one. `onAccepted` hears every result whose fence held, changed or not.
     */
    publish: (
      results: readonly FencedEntry[],
      reconcile?: (
        existing: RemoteServerUpdateEntry | undefined,
        observed: RemoteServerUpdateEntry,
        state: AppState
      ) => RemoteServerUpdateEntry,
      onAccepted?: (result: FencedEntry) => void
    ): FencedEntry[] => {
      const published: FencedEntry[] = []
      set((state) => {
        let next: Map<string, RemoteServerUpdateEntry> | null = null
        for (const result of results) {
          if (mayPublish(state, result.environmentId, result.fence)) {
            onAccepted?.(result)
            const existing = state.remoteServerUpdates.get(result.environmentId)
            const entry = reconcile ? reconcile(existing, result.entry, state) : result.entry
            if (entry === existing) {
              continue
            }
            next ??= new Map(state.remoteServerUpdates)
            next.set(result.environmentId, entry)
            published.push({ ...result, entry })
          }
        }
        return next ? { remoteServerUpdates: next } : state
      })
      return published
    },
    /** Removes still-"checking" placeholders owned by a failed foreground pass, preserving other rows. */
    removeUnchecked: (items: readonly CheckItem[]): void =>
      set((state) => {
        const next = withoutOwnedPlaceholders(state, items, mayPublish)
        return next ? { remoteServerUpdates: next } : state
      }),
    /** Settles still-"checking" entries that could not be compared, rather than leave them checking. */
    settleUnchecked: (items: readonly CheckItem[], error: string): void => {
      api.publish(offlineResultsForUnchecked(get(), items, error))
    },
    /** Checks servers whose claims are already taken; results within one window share a store write. */
    async runChecks(items: readonly CheckItem[], run: CheckRun): Promise<CheckItem[]> {
      let clientVersion: string
      try {
        clientVersion = await window.api.updater.getVersion()
      } catch (error) {
        if (run.rethrowPrerequisiteError) {
          api.removeUnchecked(items)
          throw error
        }
        api.settleUnchecked(items, remoteServerUpdateErrorMessage(error))
        return []
      }
      // A server counts as checked only once its result survives the write that publishes it: a
      // result discarded there leaves an older entry on display, which this check never observed.
      const checked: CheckItem[] = []
      const results: FencedEntry[] = []
      const itemOf = new Map<FencedEntry, CheckItem>()
      const accept = (result: FencedEntry): void => {
        const item = itemOf.get(result)
        if (item) {
          checked.push(item)
        }
      }
      let cancelPendingFlush: (() => void) | null = null
      const flush = (): void => {
        if (cancelPendingFlush !== null) {
          cancelPendingFlush()
          cancelPendingFlush = null
        }
        const published =
          results.length > 0
            ? api.publish(
                results.splice(0),
                (existing, observed, state) =>
                  reconcileObservedRemoteServerUpdate(
                    existing,
                    observed,
                    run.checkOptions,
                    run.preserveFailureDetails,
                    state.remoteServerUpdateCheckOptions !== null
                  ),
                accept
              )
            : []
        run.onPublished?.(published)
      }
      try {
        await Promise.allSettled(
          items.map(async (item) => {
            const { environment, fence } = item
            // Skip checks whose fence was already superseded (e.g. during getVersion).
            if (!mayPublish(get(), environment.id, fence)) {
              return
            }
            const entry = await inspectRemoteServerUpdate(
              environment,
              clientVersion,
              api.transportFor(environment.id, fence),
              run.checkOptions
            )
            if (!mayPublish(get(), environment.id, fence)) {
              return
            }
            const fresh = get().remoteServerUpdates.get(environment.id)?.phase === 'checking'
            // Lost contact proves nothing about a known entry, but a fresh one must not stay "checking".
            if (entry.phase !== 'offline' || !run.keepOnOffline || fresh) {
              const result = { environmentId: environment.id, fence, entry }
              itemOf.set(result, item)
              results.push(result)
              if (cancelPendingFlush === null) {
                cancelPendingFlush = scheduleFlushWindow(flush)
              }
            } else {
              // Kept as is, with the fence still held: a valid observation that writes nothing.
              checked.push(item)
            }
          })
        )
      } finally {
        flush()
      }
      return checked
    }
  }
  const recheck = async (
    environmentId: string,
    pairing: number | null,
    checkOptions?: UpdateCheckOptions
  ): Promise<void> => {
    const environment = get().runtimeEnvironments.find((entry) => entry.id === environmentId)
    // A re-pair since is another server; reconcilePairings starts its entry over.
    if (
      !environment ||
      !get().remoteServerUpdates.has(environmentId) ||
      pairing !== pairingRevisionOf(environment)
    ) {
      return
    }
    const fence = { claim: writes.claim(environmentId, pairing), pairing }
    await api.runChecks([{ environment, fence }], {
      keepOnOffline: true,
      checkOptions,
      preserveFailureDetails: true
    })
  }
  // A published check that sampled the host before it changed runtime: re-check it once, for
  // the same pairing and with the same options, only if its fence still owns the entry.
  const followUp = (published: readonly FencedEntry[], checkOptions?: UpdateCheckOptions): void => {
    for (const { environmentId, fence } of published) {
      const state = get()
      const entry = state.remoteServerUpdates.get(environmentId)
      if (
        entry &&
        mayPublish(state, environmentId, fence) &&
        isRemoteServerUpdateStale(entry, state.runtimeStatusByEnvironmentId.get(environmentId))
      ) {
        void recheck(environmentId, fence.pairing, checkOptions)
      }
    }
  }
  let foregroundRefreshTargets: ReadonlySet<string> | 'all' | null = null
  const withForegroundCatalogRefresh = <T>(targets: ReadonlySet<string> | null, fn: () => T): T => {
    const previous = foregroundRefreshTargets
    foregroundRefreshTargets = targets ?? 'all'
    try {
      return fn()
    } finally {
      foregroundRefreshTargets = previous
    }
  }
  const activeDialogCheckOptions = (state: AppState): UpdateCheckOptions | undefined =>
    state.remoteServerUpdateDialogOpen
      ? (state.remoteServerUpdateCheckOptions ?? undefined)
      : undefined
  // A re-pair under the same ID, or a removal and re-add, is another server: its entry starts over,
  // and a removed server's entry goes. Either claim ends the old pairing's update and checks.
  const reconcilePairings = (environments: readonly PublicKnownRuntimeEnvironment[]): void => {
    const { removed, repaired } = findRemoteServerPairingChanges(
      get().remoteServerUpdates,
      environments,
      writes.pairingOf
    )
    if (removed.length === 0 && repaired.length === 0) {
      return
    }
    for (const environmentId of removed) {
      writes.claim(environmentId, null)
    }
    const fences = repaired.map((environment) => {
      const pairing = pairingRevisionOf(environment)
      return { environment, fence: { claim: writes.claim(environment.id, pairing), pairing } }
    })
    set((state) => {
      const next = new Map(state.remoteServerUpdates)
      for (const environmentId of removed) {
        next.delete(environmentId)
      }
      for (const { environment } of fences) {
        next.set(environment.id, checkingRemoteServerUpdateEntry(environment))
      }
      return { remoteServerUpdates: next }
    })
    // Skip starting background checks for hosts the active foreground catalog refresh is about to
    // claim immediately, while keeping independent background checks for uncovered repaired hosts.
    const suppressed = foregroundRefreshTargets
    const backgroundFences =
      suppressed === 'all'
        ? []
        : fences.filter(({ environment }) => !suppressed?.has(environment.id))
    if (backgroundFences.length === 0) {
      return
    }
    const checkOptions = activeDialogCheckOptions(get())
    void api.runChecks(backgroundFences, {
      keepOnOffline: false,
      checkOptions,
      onPublished: (published) => followUp(published, checkOptions)
    })
  }
  // Why: an update can land outside the update flow (Update anyway, a deferred update retried on
  // reconnect, one installed on the host); every surface reads this entry, so keep it current.
  let watching = false
  const watchRuntimeChanges = (): void => {
    if (watching) {
      return
    }
    watching = true
    store.subscribe((state, previous) => {
      if (state.runtimeEnvironments !== previous.runtimeEnvironments) {
        reconcilePairings(state.runtimeEnvironments)
      }
      if (state.runtimeStatusByEnvironmentId === previous.runtimeStatusByEnvironmentId) {
        return
      }
      const options = activeDialogCheckOptions(state)
      for (const environmentId of remoteServersToRecheck(
        state.remoteServerUpdates,
        state.runtimeStatusByEnvironmentId,
        previous.runtimeStatusByEnvironmentId
      )) {
        const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
        void recheck(environmentId, environment ? pairingRevisionOf(environment) : null, options)
      }
    })
  }
  return { ...api, followUp, withForegroundCatalogRefresh, watchRuntimeChanges }
}
