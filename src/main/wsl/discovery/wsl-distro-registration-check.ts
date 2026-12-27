/**
 * Whether the registry confirms a distro unregistered. Asked only after something already failed,
 * through reg.exe (never wsl.exe, so nothing boots); a burst of failed folder reads shares one read.
 */
import { readWslDistroRegistrations, type WslDistroRegistration } from './wsl-distro-registry-id'
import { forgetUnregisteredWslDistro } from './distro-catalog'

export type ReadWslDistroRegistrations = () => Promise<WslDistroRegistration[] | null>

const SHARED_READ_TTL_MS = 15_000
const REREAD_TTL_MS = 1_000
let shared: {
  at: number
  /** On the monotonic clock; null while the read runs. */
  settledAt: number | null
  registrations: Promise<WslDistroRegistration[] | null>
  /** Set once the read settled unreadable (null). */
  failed: boolean
} | null = null

/**
 * One registry read shared by every caller (and every window) within `maxAgeMs`; a failed read is
 * shared as unknown. `maxAgeMs: 0` reads now, and that fresh read serves later callers too.
 * `retryFailed`: a settled failed read is reused only for SHARED_READ_TTL_MS, not the whole `maxAgeMs`.
 */
export function readWslDistroRegistrationsShared(
  now: () => number = Date.now,
  read: ReadWslDistroRegistrations = readWslDistroRegistrations,
  maxAgeMs: number = SHARED_READ_TTL_MS,
  { retryFailed = false }: { retryFailed?: boolean } = {}
): Promise<WslDistroRegistration[] | null> {
  const age = shared ? now() - shared.at : Number.POSITIVE_INFINITY
  // A failed read lives SHARED_READ_TTL_MS for retryFailed callers: long enough that focus can't
  // spawn reg.exe each time with WSL missing, short enough that the cards don't wait a minute.
  const failedTooLong = retryFailed && shared?.failed === true && age >= SHARED_READ_TTL_MS
  // A negative age means the clock was set back, so the entry's real age is unknown.
  if (shared && age >= 0 && age < maxAgeMs && !failedTooLong) {
    return shared.registrations
  }
  const entry: NonNullable<typeof shared> = {
    at: now(),
    settledAt: null,
    registrations: read()
      .catch(() => null)
      .then((registrations) => {
        entry.settledAt = performance.now()
        entry.failed = registrations === null
        return registrations
      }),
    failed: false
  }
  shared = entry
  return entry.registrations
}

/**
 * Reads now, for a caller about to act on a cached answer. Callers that arrive while that read runs or
 * within REREAD_TTL_MS of its end share it, so a scan of many folders starts one reg.exe, not one each.
 */
export function rereadWslDistroRegistrationsShared(): Promise<WslDistroRegistration[] | null> {
  const settledAt = shared?.settledAt ?? Number.POSITIVE_INFINITY
  if (shared && performance.now() - settledAt < REREAD_TTL_MS) {
    return shared.registrations
  }
  return readWslDistroRegistrationsShared(undefined, undefined, 0)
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
