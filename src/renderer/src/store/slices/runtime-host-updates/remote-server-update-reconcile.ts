import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'

function withObservedHostFields(
  existing: RemoteServerUpdateEntry,
  observed: RemoteServerUpdateEntry
): RemoteServerUpdateEntry {
  return {
    ...existing,
    name: observed.name,
    currentVersion: observed.currentVersion,
    clientVersion: observed.clientVersion,
    runtimeId: observed.runtimeId,
    liveTabCount: observed.liveTabCount,
    liveLeafCount: observed.liveLeafCount,
    support: observed.support,
    managedOverSsh: observed.managedOverSsh
  }
}

/**
 * Reconciles a check result with the entry currently in store so routine status observations
 * preserve operation outcomes (failed/updated) and explicit channel results on the same build.
 */
export function reconcileObservedRemoteServerUpdate(
  existing: RemoteServerUpdateEntry | undefined,
  observed: RemoteServerUpdateEntry,
  checkOptions: UpdateCheckOptions | undefined
): RemoteServerUpdateEntry {
  if (checkOptions || !existing || existing.phase === 'checking') {
    return observed
  }
  if (existing.phase === 'failed') {
    if (observed.phase === 'offline') {
      return existing.name === observed.name ? existing : { ...existing, name: observed.name }
    }
    return withObservedHostFields(existing, observed)
  }
  if (existing.phase === 'updated') {
    if (observed.phase === 'offline') {
      return existing.name === observed.name ? existing : { ...existing, name: observed.name }
    }
    return observed.phase === 'current' ? withObservedHostFields(existing, observed) : observed
  }
  if (
    existing.checkOptions &&
    observed.phase !== 'offline' &&
    observed.phase !== 'manual' &&
    observed.currentVersion === existing.currentVersion &&
    (existing.runtimeId === null || observed.runtimeId === existing.runtimeId)
  ) {
    return withObservedHostFields(existing, observed)
  }
  return observed
}
