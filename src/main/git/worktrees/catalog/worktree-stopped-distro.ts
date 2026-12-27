import {
  isWslDistroKnownUnregistered,
  readWslDistroRegistrationsShared,
  rereadWslDistroRegistrationsShared
} from '../../../wsl/discovery/wsl-distro-registration-check'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { reverifyWslMappedDriveFromGate } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  wslMappedDriveLastKnownShare,
  wslMappedDriveLetterForCheck
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { noWslForMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-verification'

const REGISTRATIONS_MAX_AGE_MS = 60_000

/** Whether any registered distro isn't known to run, so an unknown path could start one. */
export async function mayStartStoppedDistro(): Promise<boolean> {
  if (noWslForMappedDrives()) {
    return false
  }
  const registrations = await readRegistrations()
  if (!registrations) {
    return true
  }
  for (const { distro } of registrations) {
    if (await blockedWslDistroForPath(`\\\\wsl.localhost\\${distro}\\`)) {
      return true
    }
  }
  return false
}

function readRegistrations() {
  return readWslDistroRegistrationsShared(undefined, undefined, REGISTRATIONS_MAX_AGE_MS, {
    retryFailed: true
  })
}

/** Windows gave no answer about the drive (after asking again), so it may be a distro's share. */
async function isOnUnclassifiedDrive(path: string): Promise<boolean> {
  const letter = process.platform === 'win32' ? wslMappedDriveLetterForCheck(path) : null
  if (!letter || wslDistroForPath(path) || noWslForMappedDrives()) {
    return false
  }
  await reverifyWslMappedDriveFromGate(path)
  const known = wslMappedDriveLastKnownShare(letter)
  return !wslDistroForPath(path) && (!known || known.lookup === 'failed')
}

/** The distro of `path` when WSL itself said it is not running. */
export async function confirmedStoppedDistro(path: string): Promise<string | undefined> {
  const blocked = await blockedWslDistroForPath(path)
  return blocked?.state === 'stopped' ? blocked.distro : undefined
}

/** The distro a look at `path` would start; true when its drive may lead into one Orca can't name. */
export async function distroKeptStopped(path: string): Promise<string | true | null> {
  if (await isOnUnclassifiedDrive(path)) {
    return (await mayStartStoppedDistro()) || null
  }
  const blocked = await blockedWslDistroForPath(path)
  if (!blocked || blocked.state === 'offline') {
    return blocked?.distro ?? null
  }
  // Nothing can start a distro that is gone, so Git may say its folders are missing.
  const unregistered =
    (await isWslDistroKnownUnregistered(blocked.distro, readRegistrations)) &&
    // It may have been imported again since the cached read, and a look would start it.
    (await isWslDistroKnownUnregistered(blocked.distro, rereadWslDistroRegistrationsShared))
  return unregistered ? null : blocked.distro
}
