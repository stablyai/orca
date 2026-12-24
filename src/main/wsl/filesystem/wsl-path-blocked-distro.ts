import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isWslUserActFor } from '../discovery/wsl-user-act-scope'
import {
  readWslDistroRunningState,
  wasWslDistroWokenSince,
  type WslDistroRunningState
} from '../discovery/wsl-background-distro-gate'
import {
  isWslMappedDriveHeld,
  wslMappedDriveDistroForPath
} from './wsl-mapped-drive-last-known-read'
import {
  confirmWslMappedDriveLetterFromGate,
  reverifyWslMappedDriveFromGate
} from './wsl-mapped-drive-gate-checks'
import { holdWslDistroStopped, isWslDistroStoppedHeld } from './wsl-stopped-distro-hold'
import { wslBridgeOfflineSubjectOfPath } from '../host-lifecycle/wsl-bridge-offline'
import { wasWslDistroSeenRunningWithin } from '../discovery/wsl-distro-seen-running'

// Any 9P touch of `\\wsl.localhost\<distro>` boots a stopped distro, so background reads ask first.
// Most stops are signalled (watcher or relay exit, or a read that saw it), but one with no Orca
// process in the distro is not, so a running read is trusted only this long: at most four wsl.exe a minute.
export const WSL_UNC_RUNNING_LEASE_MS = 15_000

/**
 * `offline`: a local bridge project once the bridge is offline (slice 10). Not a running state: no
 * act lifts it and nothing should wait for the distro, so callers must not offer to start it.
 */
export type BlockedWslDistro = {
  distro: string
  state: Exclude<WslDistroRunningState, 'running'> | 'offline'
  /** Offline only: a Windows drive seen through the distro. */
  drive?: boolean
  /** Offline only: a Windows-drive project's workspace inside the distro. */
  driveProject?: true
}

async function blockedDistro(
  distro: string | null | undefined,
  leaseMs: number,
  fresh: boolean
): Promise<BlockedWslDistro | null> {
  if (!distro || isWslUserActFor(distro)) {
    return null
  }
  if (!fresh && isWslDistroStoppedHeld(distro)) {
    return { distro, state: 'stopped' }
  }
  // A process in the distro reported in within the lease (say, its WSL watcher): no list needed.
  // Quick Open and search after an idle gap must not wait on a fresh wsl.exe list.
  if (!fresh && wasWslDistroSeenRunningWithin(distro, leaseMs)) {
    return null
  }
  const readStartedAt = performance.now()
  const state = await readWslDistroRunningState(distro, {
    startedAfter: performance.now() - leaseMs,
    retryUnverifiable: true
  })
  // A distro woken during the read, or within a lease of the list that answered it (itself up to a
  // lease old), may still be booting: a "stopped" probe that beat the boot keeps the lease, unheld.
  const wokenSince = Math.min(readStartedAt, performance.now() - 2 * leaseMs)
  if (state === 'stopped' && !wasWslDistroWokenSince(distro, wokenSince)) {
    holdWslDistroStopped(distro)
  }
  return state === 'running' ? null : { distro, state }
}

/**
 * Why a background touch of `path` must not happen now, or null when it is safe. `wslDistro` covers
 * a host path whose Git still runs through `wsl.exe` in that distro; either one stopped refuses.
 */
export async function blockedWslDistroForPath(
  path: string,
  wslDistro?: string | null,
  /** `fresh`: read past a held "stopped" answer, for callers that must see a start within the lease. */
  options: { leaseMs?: number; fresh?: boolean } = {}
): Promise<BlockedWslDistro | null> {
  if (process.platform !== 'win32') {
    return null
  }
  // Before the user-act pass and any probe: offline refuses every touch, and asks WSL nothing.
  const offline = wslBridgeOfflineSubjectOfPath(path)
  if (offline) {
    return { ...offline, state: 'offline' }
  }
  const leaseMs = options.leaseMs ?? WSL_UNC_RUNNING_LEASE_MS
  const fresh = options.fresh === true
  const uncDistro = parseWslUncPath(path)?.distro
  let pathDistro = uncDistro ?? wslMappedDriveDistroForPath(path)
  let blocked = await blockedDistro(pathDistro, leaseMs, fresh)
  if (pathDistro && !uncDistro) {
    // Refusing on a saved drive answer (after the hold check), confirm the drive still maps there;
    // allowing on one, confirm it was not remapped to a stopped distro since. Neither opens the drive.
    await (blocked && !isWslMappedDriveHeld(path)
      ? reverifyWslMappedDriveFromGate(path)
      : confirmWslMappedDriveLetterFromGate(path))
    const current = wslMappedDriveDistroForPath(path)
    if (blocked || current !== pathDistro) {
      pathDistro = current
      blocked = await blockedDistro(pathDistro, leaseMs, fresh)
    }
    if (!blocked && pathDistro && isWslMappedDriveHeld(path) && !isWslUserActFor(pathDistro)) {
      blocked = { distro: pathDistro, state: 'unverifiable' }
    }
  }
  const runtimeDistro = wslDistro && wslDistro !== pathDistro ? wslDistro : null
  return blocked ?? (await blockedDistro(runtimeDistro, leaseMs, fresh))
}
