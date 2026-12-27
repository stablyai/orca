import type { RemoteServerUpdaterSnapshot } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTiming
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-entry'
import { offeredOrcaVersion } from './host-orca-update-snapshot'

// A phone polls gently: once a second is enough to move a progress bar and see the restart.
export const PHONE_UPDATE_TIMING: RemoteServerUpdateTiming = {
  operationTimeoutMs: 10 * 60 * 1000,
  reconnectTimeoutMs: 3 * 60 * 1000,
  pollIntervalMs: 1000
}

/** A fresh update from what the computer's updater offers now. */
export function startEntry(
  hostId: string,
  name: string,
  snapshot: RemoteServerUpdaterSnapshot
): RemoteServerUpdateEntry {
  return {
    environmentId: hostId,
    name,
    phase: 'available',
    currentVersion: snapshot.appVersion,
    targetVersion: offeredOrcaVersion(snapshot),
    progress: null,
    runtimeId: snapshot.runtimeId,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: snapshot.support,
    error: null
  }
}

// A fresh try asks for its own restart; only "Check again" reuses the one already accepted.
export function withoutInstall(entry: RemoteServerUpdateEntry): RemoteServerUpdateEntry {
  const { install: _accepted, ...rest } = entry
  return rest
}
