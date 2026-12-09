/**
 * Notices a drive letter saved as a distro share being remapped mid-session (to another distro's
 * share, or off WSL) without ever opening the drive. A persistent mapping is compared in-process
 * against HKCU\Network\<letter>\RemotePath, the value `net use /persistent:yes` and Explorer's
 * "Reconnect at sign-in" write (and the classifier's script reads first), so no process runs
 * until it differs. A session-only mapping or a subst has no such key: those are caught only by
 * a timed classifier run, and only while some distro may be stopped, since a remap to a running
 * distro boots nothing.
 */
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { getCachedWslDistros } from '../discovery/distro-catalog'
import { wasWslDistroLastSeenRunningSettled } from '../discovery/wsl-background-distro-gate'
import { peekWslInstallation } from '../discovery/wsl-installation'
import { classifyDriveLetters, driveLetterClassifiedAt } from './drive-letter-kinds'
import {
  wslMappedDriveAnswers,
  wslMappedDriveLastKnownWslShare
} from './wsl-mapped-drive-last-known'
import { isWslDistroStoppedHeld } from './wsl-stopped-distro-hold'

const MINUTE = 60_000
// After a run, a registry value the classifier still disagrees with waits this long to rerun.
const MISMATCH_RERUN_MS = 10_000
// The timer for a letter with no registry key: a minute when another distro may be stopped and
// could be the remap's target, five otherwise; doubled per run that found no drive there.
const FALLBACK_MULTI_DISTRO_MS = MINUTE
const FALLBACK_SINGLE_DISTRO_MS = 5 * MINUTE
const FALLBACK_MAX_MS = 30 * MINUTE
const DRIVE_PATH = /^([A-Za-z]):(?:[\\/]|$)/

type RegistryRead = { share: string } | 'absent' | 'unreadable'
type Registry = ReturnType<typeof loadWindowsNativeRegistry>

// Undefined until loaded; null when the addon is missing, so a read never retries resolving it.
let registry: Registry | null | undefined
// Consecutive timed runs in which the classifier named no drive at the letter (a dropped mapping).
const misses = new Map<string, number>()
let running: Promise<void> | null = null

/** The persistent mapping's remote path, read in-process (microseconds, no process); never opens the drive. */
function readRegistryShare(letter: string): RegistryRead {
  if (registry === undefined) {
    try {
      registry = loadWindowsNativeRegistry()
    } catch {
      registry = null
    }
  }
  if (!registry) {
    return 'unreadable'
  }
  try {
    // The addon returns null only for an absent key and throws on any other failure.
    const values = registry.getRegistryKey(registry.HK.CU, `Network\\${letter}`)
    const remote = values
      ? Object.entries(values).find(([name]) => name.toLowerCase() === 'remotepath')?.[1]?.value
      : undefined
    return typeof remote === 'string' && remote.trim() ? { share: remote.trim() } : 'absent'
  } catch {
    return 'unreadable'
  }
}

function sameShare(left: string, right: string): boolean {
  const normalize = (share: string): string => share.replace(/[\\/]+$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

/** Every distro was named by a running list from the last minute (no new wsl.exe). */
function everyWslDistroSeenRunning(distros: readonly string[] | null): boolean {
  return (
    distros !== null &&
    distros.every((distro) => wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: MINUTE }))
  )
}

function fallbackIntervalMs(letter: string, distros: readonly string[]): number {
  const base = distros.length > 1 ? FALLBACK_MULTI_DISTRO_MS : FALLBACK_SINGLE_DISTRO_MS
  return Math.min(base * 2 ** (misses.get(letter) ?? 0), FALLBACK_MAX_MS)
}

/** Whether `letter`, saved as a distro share, is due a classifier run now. */
function isDue(letter: string, now: number): boolean {
  const saved = wslMappedDriveLastKnownWslShare(letter)
  const distro = saved ? parseWslUncPath(saved)?.distro : undefined
  // A held-stopped saved distro is already refused; its refusal re-verifies on its own cadence.
  if (!saved || !distro || isWslDistroStoppedHeld(distro)) {
    return false
  }
  const at = driveLetterClassifiedAt(letter)
  const age = at === undefined ? Number.POSITIVE_INFINITY : now - at
  const persistent = readRegistryShare(letter)
  if (typeof persistent === 'object') {
    return !sameShare(persistent.share, saved) && age >= MISMATCH_RERUN_MS
  }
  // The timer only matters while the saved distro runs: a stopped one refuses the read anyway.
  if (!wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: MINUTE })) {
    return false
  }
  const distros = getCachedWslDistros()
  if (
    peekWslInstallation() === 'absent' ||
    !distros?.length ||
    everyWslDistroSeenRunning(distros)
  ) {
    return false
  }
  return age >= fallbackIntervalMs(letter, distros)
}

/** One classifier run for every letter saved in WSL; a run in flight is joined, not repeated. */
function runForAllWslLetters(): Promise<void> {
  running ??= (async () => {
    const letters = wslMappedDriveAnswers()
      .filter(({ letter }) => wslMappedDriveLastKnownWslShare(letter) !== null)
      .map(({ letter }) => letter)
    const kinds = await classifyDriveLetters(letters, undefined, 0).catch(() => null)
    if (!kinds) {
      return
    }
    for (const letter of letters) {
      const named = kinds.some((kind) => kind.letter === letter && kind.share !== null)
      // Still saved in WSL with no drive named: a dropped mapping, so its timer backs off.
      if (!named && wslMappedDriveLastKnownWslShare(letter) !== null) {
        misses.set(letter, (misses.get(letter) ?? 0) + 1)
      } else {
        misses.delete(letter)
      }
    }
  })().finally(() => {
    running = null
  })
  return running
}

function dueLetter(path: string, now: number): string | null {
  const letter = process.platform === 'win32' ? DRIVE_PATH.exec(path)?.[1]?.toUpperCase() : null
  return letter && letter !== 'C' && isDue(letter, now) ? letter : null
}

/**
 * A gate about to allow a read on a drive saved as a distro share: when the letter is due, waits
 * for its classifier run, so a remap to a stopped distro is refused on this read.
 */
export async function confirmWslMappedDriveLetter(
  path: string,
  now: number = Date.now()
): Promise<void> {
  if (dueLetter(path, now)) {
    await runForAllWslLetters()
  }
}

/** A synchronous reader of a drive saved as a distro share: the same check, in the background. */
export function recheckWslMappedDriveLetterInBackground(
  path: string,
  now: number = Date.now()
): void {
  if (dueLetter(path, now)) {
    void runForAllWslLetters()
  }
}
