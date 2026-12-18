import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeHostStatusSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatusSlice, RuntimeStatusStoreState } from './runtime-status-types'

import { ensureBrowserClientHostsForRestoredPages } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import { replayClientHostedBrowserCloseIntents } from '@/runtime/browser/closing/client-hosted-browser-close-intent-replay'

/** A snapshot before initial hydration or with a newer pairing revision outruns the renderer catalog (P1-C, #47481). */
export function snapshotOutrunsCatalog(
  snapshot: RuntimeHostStatusSnapshot,
  state: Pick<RuntimeStatusSlice, 'runtimeEnvironments' | 'runtimeEnvironmentCatalogHydrated'>
): boolean {
  if (!state.runtimeEnvironmentCatalogHydrated && !snapshot.sharedHost) {
    return true
  }
  const environment = state.runtimeEnvironments.find((entry) => entry.id === snapshot.environmentId)
  return (
    environment !== undefined &&
    snapshot.pairingRevision > (environment.pairingRevision ?? environment.createdAt)
  )
}

export function applyRuntimeHostStatusSnapshot(
  snapshot: RuntimeHostStatusSnapshot,
  state: RuntimeStatusStoreState,
  publishEvidence: (entry: RuntimeEnvironmentStatus) => void
): void {
  const environment = state.runtimeEnvironments.find((entry) => entry.id === snapshot.environmentId)
  // A shared host is in no paired catalog; main alone says it is one.
  const listed = environment
    ? (environment.pairingRevision ?? environment.createdAt) === snapshot.pairingRevision
    : snapshot.sharedHost === true
  if (!listed) {
    return
  }
  const previous = state.runtimeStatusByEnvironmentId.get(snapshot.environmentId)
  if (previous?.snapshot && previous.snapshot.sequence >= snapshot.sequence) {
    return
  }
  const entry: RuntimeEnvironmentStatus = {
    ...runtimeEnvironmentStatusFromSnapshot(snapshot),
    connectionGeneration: previous?.connectionGeneration,
    hostContactEpoch: previous?.hostContactEpoch
  }
  if (entry.status) {
    state.setRuntimeEnvironmentStatus(snapshot.environmentId, entry)
    if (previous?.status == null) {
      void ensureBrowserClientHostsForRestoredPages(state)
      void replayClientHostedBrowserCloseIntents(snapshot.environmentId, {
        clientHostedBrowserCloseIntentsByEnvironment:
          state.clientHostedBrowserCloseIntentsByEnvironment,
        clearClientHostedBrowserCloseIntents: state.clearClientHostedBrowserCloseIntents
      })
    }
  } else {
    // Lost contact or a failed method observes no runtime session ending.
    publishEvidence(entry)
  }
}
