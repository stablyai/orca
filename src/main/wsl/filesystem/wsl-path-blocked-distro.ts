import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isWslUserActFor } from '../discovery/wsl-user-act-scope'
import {
  readWslDistroRunningState,
  wasWslDistroWokenSince,
  type WslDistroRunningState
} from '../discovery/wsl-background-distro-gate'
import { wslMappedDriveDistroForPath } from './wsl-mapped-drive-last-known-read'
import {
  recheckWslMappedDriveFromGate,
  reverifyWslMappedDriveFromGate
} from './wsl-mapped-drive-gate-checks'
import { holdWslDistroStopped, isWslDistroStoppedHeld } from './wsl-stopped-distro-hold'

// Any 9P touch of `\\wsl.localhost\<distro>` boots a stopped distro, so background reads ask first.
// Most stops are signalled (watcher or relay exit, or a read that saw it), but one with no Orca
// process in the distro is not, so a running read is trusted only this long: at most four wsl.exe a minute.
export const WSL_UNC_RUNNING_LEASE_MS = 15_000

export type BlockedWslDistro = { distro: string; state: Exclude<WslDistroRunningState, 'running'> }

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
  const leaseMs = options.leaseMs ?? WSL_UNC_RUNNING_LEASE_MS
  const fresh = options.fresh === true
  const uncDistro = parseWslUncPath(path)?.distro
  let pathDistro = uncDistro ?? wslMappedDriveDistroForPath(path)
  if (pathDistro && !uncDistro) {
    // Allowing on a saved drive answer: a remap to another distro shows in a throttled background
    // recheck (never opening the drive), so a later read is refused if that distro is stopped.
    recheckWslMappedDriveFromGate(path)
  }
  let blocked = await blockedDistro(pathDistro, leaseMs, fresh)
  if (blocked && !uncDistro) {
    // Refusing on a saved drive answer: confirm the drive still maps there (never opening it).
    await reverifyWslMappedDriveFromGate(path)
    pathDistro = wslMappedDriveDistroForPath(path)
    blocked = await blockedDistro(pathDistro, leaseMs, fresh)
  }
  const runtimeDistro = wslDistro && wslDistro !== pathDistro ? wslDistro : null
  return blocked ?? (await blockedDistro(runtimeDistro, leaseMs, fresh))
}
