import {
  compareAppVersions,
  isPerfPrereleaseAppVersion,
  isPrereleaseAppVersion,
  isValidAppVersion
} from '../../../../../shared/app-lifecycle/identity/app-version'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  isRuntimeHostPairingRefused,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { deriveFleetTarget } from '@/store/slices/runtime-host-updates/fleet-update-target'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import type { AppState } from '@/store/types'

export type FleetMachineKind =
  | 'local'
  | 'remote-auto'
  | 'remote-after-restart'
  | 'remote-manual'
  | 'remote-offline'

const channelOf = (version: string): 'perf' | 'rc' | 'stable' =>
  isPerfPrereleaseAppVersion(version) ? 'perf' : isPrereleaseAppVersion(version) ? 'rc' : 'stable'

/**
 * How a remote server reaches `target`, or null when it is not behind it: already there, newer, on
 * another prerelease channel, or not yet read.
 */
export function classifyRemoteFleetMachine(
  entry: RemoteServerUpdateEntry,
  status: RuntimeEnvironmentStatus | undefined,
  target: string,
  runningVersion: string | null
): FleetMachineKind | null {
  if (entry.phase === 'offline' || isRuntimeHostPairingRefused(status)) {
    return 'remote-offline'
  }
  const current = entry.currentVersion
  if (current === null || !isValidAppVersion(current) || !isValidAppVersion(target)) {
    return entry.phase === 'manual' ? 'remote-manual' : null
  }
  if (compareAppVersions(current, target) >= 0) {
    return null
  }
  const channel = channelOf(target)
  if (channel !== 'stable' && channel !== channelOf(current)) {
    return null
  }
  if (entry.managedOverSsh) {
    return 'remote-after-restart'
  }
  const capabilities = lastVerifiedRuntimeStatus(status)?.capabilities ?? []
  if (!capabilities.includes(REMOTE_SERVER_UPDATE_CAPABILITY) || !entry.support?.automatic) {
    return 'remote-manual'
  }
  // Without a pin the host can only move to the newest release, which is this app's only once it runs.
  return target === runningVersion || capabilities.includes(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY)
    ? 'remote-auto'
    : 'remote-after-restart'
}

/** Servers behind the fleet target, one id per line in catalog order; '' when none or in a paired web window. */
export function fleetBehindKey(
  entries: ReadonlyMap<string, RemoteServerUpdateEntry>,
  statuses: RuntimeStatuses,
  target: string | null,
  runningVersion: string | null
): string {
  if (target === null || isPairedWebClientWindow()) {
    return ''
  }
  let ids = ''
  for (const entry of entries.values()) {
    const kind = classifyRemoteFleetMachine(
      entry,
      statuses.get(entry.environmentId),
      target,
      runningVersion
    )
    if (kind !== null && kind !== 'remote-offline') {
      ids += ids ? `\n${entry.environmentId}` : entry.environmentId
    }
  }
  return ids
}

export const selectFleetTarget = (state: AppState): string | null =>
  deriveFleetTarget(state.updateStatus, state.fleetTargetLatch, state.runningAppVersion)

export const selectFleetBehindKey = (state: AppState, statuses: RuntimeStatuses): string =>
  fleetBehindKey(
    state.remoteServerUpdates,
    statuses,
    selectFleetTarget(state),
    state.runningAppVersion
  )

type FleetSortable = { kind: FleetMachineKind; phase: string; stoppingChats: number }

const priority = (row: FleetSortable): number =>
  row.kind === 'local'
    ? 0
    : row.phase === 'failed'
      ? 1
      : row.kind === 'remote-manual'
        ? 2
        : row.stoppingChats > 0
          ? 3
          : 4

/** This machine first, then failed, manual, and chat-stopping servers, so a cut list never hides them. */
export function sortFleetRows<T extends FleetSortable>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => priority(left) - priority(right))
}
