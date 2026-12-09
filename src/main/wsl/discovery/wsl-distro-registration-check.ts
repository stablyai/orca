/**
 * Whether the registry confirms a distro unregistered. Asked only after something already failed,
 * through one shared reg.exe read (never wsl.exe, so nothing boots), so a burst of failures costs one.
 */
import { readWslDistroRegistrations, type WslDistroRegistration } from './wsl-distro-registry-id'
import { forgetUnregisteredWslDistro } from './distro-catalog'

export type ReadWslDistroRegistrations = () => Promise<WslDistroRegistration[] | null>

const SHARED_READ_TTL_MS = 15_000
let shared: { at: number; registrations: Promise<WslDistroRegistration[] | null> } | null = null

/**
 * One registry read shared by every caller (and every window) within `maxAgeMs`; a failed read is
 * shared as unknown. `maxAgeMs: 0` reads now, and that fresh read serves later callers too.
 */
export function readWslDistroRegistrationsShared(
  now: () => number = Date.now,
  read: ReadWslDistroRegistrations = readWslDistroRegistrations,
  maxAgeMs: number = SHARED_READ_TTL_MS
): Promise<WslDistroRegistration[] | null> {
  if (shared && now() - shared.at < maxAgeMs) {
    return shared.registrations
  }
  const registrations = read().catch(() => null)
  shared = { at: now(), registrations }
  return registrations
}

/** Unregistered only on a read that lists distros without it; an unreadable or empty read is unknown. */
export async function isWslDistroKnownUnregistered(
  distro: string,
  read: ReadWslDistroRegistrations = readWslDistroRegistrationsShared
): Promise<boolean> {
  const registrations = await read().catch(() => null)
  if (!registrations || registrations.length === 0) {
    return false
  }
  const key = distro.trim().toLowerCase()
  return !registrations.some((entry) => entry.distro.trim().toLowerCase() === key)
}

/**
 * Forgets `distro` from the cached list only once the registry confirms it unregistered, so a
 * misread exit (say `wsl -d typo` typed in the pane) can't hide a distro that is still installed.
 */
export async function confirmUnregisteredWslDistro(
  distro: string,
  read?: ReadWslDistroRegistrations
): Promise<boolean> {
  if (!(await isWslDistroKnownUnregistered(distro, read))) {
    return false
  }
  forgetUnregisteredWslDistro(distro)
  return true
}
