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
import { createRemoteServerUpdateWriteOrder } from './remote-server-update-write-order'

// Results landing within this window of each other share one store write (each write copies the map).
const CHECK_PUBLISH_WINDOW_MS = 100

/** A check's or update's right to publish: its claim in the write order and its pairing. */
export type WriteFence = { claim: number; pairing: number | null }
export type CheckItem = { environment: PublicKnownRuntimeEnvironment; fence: WriteFence }
export type FencedEntry = {
  environmentId: string
  fence: WriteFence
  entry: RemoteServerUpdateEntry
}
export type CheckRun = {
  keepOnOffline: boolean
  checkOptions?: UpdateCheckOptions
  onPublished?: (published: readonly FencedEntry[]) => void
}

/** Who may write a server's update entry: the newest claim, for a listed server, same pairing. */
export function createRemoteServerUpdatePublisher(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState']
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
    /** Entries whose server is gone from the catalog, or now paired anew under the same ID. */
    pairingChanges(
      entries: ReadonlyMap<string, RemoteServerUpdateEntry>,
      environments: readonly PublicKnownRuntimeEnvironment[]
    ): { removed: string[]; repaired: PublicKnownRuntimeEnvironment[] } {
      const byId = new Map(environments.map((environment) => [environment.id, environment]))
      const removed: string[] = []
      const repaired: PublicKnownRuntimeEnvironment[] = []
      for (const environmentId of entries.keys()) {
        const environment = byId.get(environmentId)
        const recorded = writes.pairingOf(environmentId)
        if (!environment) {
          removed.push(environmentId)
        } else if (recorded != null && recorded !== pairingRevisionOf(environment)) {
          repaired.push(environment)
        }
      }
      return { removed, repaired }
    },
    mayPublish,
    /** A transport that main binds to the fence's pairing and that stops once the fence is lost. */
    transportFor: (environmentId: string, fence: WriteFence) =>
      createRemoteServerUpdateTransport({
        pairingRevision: fence.pairing,
        isCurrent: () => mayPublish(get(), environmentId, fence)
      }),
    /** Publishes, in one write, each result whose fence still holds, and returns those; a no-op notifies no one. */
    publish: (
      results: readonly FencedEntry[],
      reconcile?: (
        existing: RemoteServerUpdateEntry | undefined,
        observed: RemoteServerUpdateEntry
      ) => RemoteServerUpdateEntry
    ): FencedEntry[] => {
      const published: FencedEntry[] = []
      set((state) => {
        let next: Map<string, RemoteServerUpdateEntry> | null = null
        for (const result of results) {
          if (mayPublish(state, result.environmentId, result.fence)) {
            const existing = state.remoteServerUpdates.get(result.environmentId)
            const entry = reconcile ? reconcile(existing, result.entry) : result.entry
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
    /** Settles still-"checking" entries that could not be compared, rather than leave them checking. */
    settleUnchecked(items: readonly CheckItem[], error: string): void {
      const state = get()
      const results = items.filter(
        ({ environment }) => state.remoteServerUpdates.get(environment.id)?.phase === 'checking'
      )
      api.publish(
        results.map(({ environment, fence }) => ({
          environmentId: environment.id,
          fence,
          entry: { ...checkingRemoteServerUpdateEntry(environment), phase: 'offline', error }
        }))
      )
    },
    /** Checks servers whose claims are already taken; results within one window share a store write. */
    async runChecks(items: readonly CheckItem[], run: CheckRun): Promise<void> {
      let clientVersion: string
      try {
        clientVersion = await window.api.updater.getVersion()
      } catch (error) {
        api.settleUnchecked(items, remoteServerUpdateErrorMessage(error))
        return
      }
      const results: FencedEntry[] = []
      let timer: number | null = null
      const flush = (): void => {
        if (timer !== null) {
          window.clearTimeout(timer)
          timer = null
        }
        const published =
          results.length > 0
            ? api.publish(results.splice(0), (existing, observed) =>
                reconcileObservedRemoteServerUpdate(existing, observed, run.checkOptions)
              )
            : []
        run.onPublished?.(published)
      }
      try {
        await Promise.allSettled(
          items.map(async ({ environment, fence }) => {
            const entry = await inspectRemoteServerUpdate(
              environment,
              clientVersion,
              api.transportFor(environment.id, fence),
              run.checkOptions
            )
            const fresh = get().remoteServerUpdates.get(environment.id)?.phase === 'checking'
            // Lost contact proves nothing about a known entry, but a fresh one must not stay "checking".
            if (entry.phase !== 'offline' || !run.keepOnOffline || fresh) {
              results.push({ environmentId: environment.id, fence, entry })
              timer ??= window.setTimeout(flush, CHECK_PUBLISH_WINDOW_MS)
            }
          })
        )
      } finally {
        flush()
      }
    }
  }
  return api
}
