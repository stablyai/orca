import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { pairingRevisionOf } from '../runtime-status/runtime-environment-peer-replacement'
import { createRemoteServerUpdateTransport } from './remote-server-update-transport'
import { createRemoteServerUpdateWriteOrder } from './remote-server-update-write-order'

/** A check's or update's right to publish: its claim in the write order and its pairing. */
export type WriteFence = { claim: number; pairing: number | null }
export type FencedEntry = {
  environmentId: string
  fence: WriteFence
  entry: RemoteServerUpdateEntry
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
  return {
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
    /** Publishes, in one write, each result whose fence still holds; a no-op notifies no one. */
    publish: (results: readonly FencedEntry[]) =>
      set((state) => {
        let next: Map<string, RemoteServerUpdateEntry> | null = null
        for (const { environmentId, fence, entry } of results) {
          if (mayPublish(state, environmentId, fence)) {
            next ??= new Map(state.remoteServerUpdates)
            next.set(environmentId, entry)
          }
        }
        return next ? { remoteServerUpdates: next } : state
      })
  }
}
