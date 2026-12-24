/**
 * Notices a drive letter saved as a distro share being remapped mid-session (to another distro's
 * share, or off WSL) without ever opening the drive. A persistent mapping is compared in-process
 * against HKCU\Network\<letter>\RemotePath, the value `net use /persistent:yes` and Explorer's
 * "Reconnect at sign-in" write (and the classifier's script reads first), so no process runs
 * until it differs; a gate then waits for that run. A session-only mapping or a subst has no such
 * key: those are caught only by a timed classifier run in the background, and only while another
 * distro may be stopped, since a remap to a running distro boots nothing.
 */
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { getCachedWslDistros } from '../discovery/distro-catalog'
import { peekConfirmedRunningWslDistrosObservation } from '../discovery/wsl-running-distro-cache'
import { peekWslInstallation } from '../discovery/wsl-installation'
import { classifyDriveLetters, driveLetterClassifiedAt } from './drive-letter-kinds'
import {
  rememberWslMappedDriveRead,
  wslMappedDriveAnswers,
  wslMappedDriveLastKnownWslShare
} from './wsl-mapped-drive-last-known'
import { isWslDistroStoppedHeld } from './wsl-stopped-distro-hold'

const MINUTE = 60_000
// After a run, a registry value the classifier still disagrees with waits this long to rerun.
const MISMATCH_RERUN_MS = 10_000
// Sweeps ask about many paths on one letter in a loop: one registry read serves them this long.
const REGISTRY_READ_TTL_MS = 1_000
// The timer for a letter with no registry key (see timerIntervalMs).
const TIMER_KNOWN_STOPPED_MS = MINUTE
const TIMER_UNKNOWN_MS = 5 * MINUTE
const TIMER_MAX_MS = 30 * MINUTE
const DRIVE_PATH = /^([A-Za-z]):(?:[\\/]|$)/

type RegistryRead = { share: string } | 'absent' | 'unreadable'
type Registry = ReturnType<typeof loadWindowsNativeRegistry>

// Undefined until loaded; null when the addon is missing, so a read never retries resolving it.
let registry: Registry | null | undefined
// Consecutive timed runs in which the classifier named no drive at the letter (a dropped mapping).
const misses = new Map<string, number>()
let running: Promise<void> | null = null
const registryReads = new Map<string, { read: RegistryRead; at: number }>()
// Letters whose persistent mapping was seen since their last run: its key vanishing is a remap
// (`net use L: /delete`, then a subst or a session-only mapping) even where the timer never runs.
const seenPersistent = new Set<string>()

/** The persistent mapping's remote path, read in-process (microseconds, no process); never opens the drive. */
function readRegistryShareUncached(letter: string): RegistryRead {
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

function readRegistryShare(letter: string, now: number): RegistryRead {
  const cached = registryReads.get(letter)
  if (cached && now >= cached.at && now - cached.at < REGISTRY_READ_TTL_MS) {
    return cached.read
  }
  const read = readRegistryShareUncached(letter)
  registryReads.set(letter, { read, at: now })
  return read
}

/**
 * Whether two spellings name one share: either UNC host, the distro in any case, and the Linux path
 * with or without a trailing slash (a user act saves the resolved spelling, not the registry's).
 */
function sameShare(left: string, right: string): boolean {
  const parsedLeft = parseWslUncPath(left)
  const parsedRight = parseWslUncPath(right)
  if (!parsedLeft || !parsedRight) {
    const normalize = (share: string): string => share.replace(/[\\/]+$/, '').toLowerCase()
    return normalize(left) === normalize(right)
  }
  const linuxPath = (path: string): string => path.replace(/\/+$/, '') || '/'
  return (
    parsedLeft.distro.toLowerCase() === parsedRight.distro.toLowerCase() &&
    linuxPath(parsedLeft.linuxPath) === linuxPath(parsedRight.linuxPath)
  )
}

/** The last running list, when probed within the last minute; null when none is that fresh. */
function recentRunningDistros(): readonly string[] | null {
  const observation = peekConfirmedRunningWslDistrosObservation()
  return observation && performance.now() - observation.probeStartedAt <= MINUTE
    ? observation.distros
    : null
}

const sameDistro = (left: string, right: string): boolean =>
  left.trim().toLowerCase() === right.trim().toLowerCase()

/**
 * How long a letter with no registry key waits for a timed run, or null for none: a remap can boot
 * only another distro that isn't running, so none while every other one ran in a recent list, nor
 * while the saved one is missing from it (its reads are refused anyway). A minute when another is
 * known stopped, five when no recent list says; doubled per run that found no drive there.
 */
function timerIntervalMs(letter: string, savedDistro: string): number | null {
  const distros = getCachedWslDistros()
  const others = (distros ?? []).filter((distro) => !sameDistro(distro, savedDistro))
  if (peekWslInstallation() === 'absent' || others.length === 0) {
    return null
  }
  const running = recentRunningDistros()
  const isRunning = (distro: string): boolean =>
    running?.some((candidate) => sameDistro(candidate, distro)) ?? false
  if (running && (!isRunning(savedDistro) || others.every(isRunning))) {
    return null
  }
  const base = running ? TIMER_KNOWN_STOPPED_MS : TIMER_UNKNOWN_MS
  return Math.min(base * 2 ** (misses.get(letter) ?? 0), TIMER_MAX_MS)
}

type DueReason = 'mismatch' | 'adopt' | 'timer' | null

/**
 * Whether `letter`, saved as a distro share, is due a classifier run now: `mismatch` when its
 * persistent mapping names another share or has vanished since seen, `adopt` when it names another
 * share right after a run (take the registry's answer, no run), `timer` when it has none and its
 * timer is up.
 */
function dueReason(letter: string, now: number): DueReason {
  const saved = wslMappedDriveLastKnownWslShare(letter)
  const distro = saved ? parseWslUncPath(saved)?.distro : undefined
  // A held-stopped saved distro is already refused; its refusal re-verifies on its own cadence.
  if (!saved || !distro || isWslDistroStoppedHeld(distro)) {
    return null
  }
  const at = driveLetterClassifiedAt(letter)
  const age = at === undefined ? Number.POSITIVE_INFINITY : now - at
  const persistent = readRegistryShare(letter, now)
  if (typeof persistent === 'object') {
    seenPersistent.add(letter)
    if (sameShare(persistent.share, saved)) {
      return null
    }
    // Just classified, yet the registry differs (the drive was remapped while that run was in
    // flight): take the registry's answer rather than run again within MISMATCH_RERUN_MS.
    return age >= MISMATCH_RERUN_MS ? 'mismatch' : 'adopt'
  }
  if (persistent === 'absent' && seenPersistent.has(letter)) {
    return age >= MISMATCH_RERUN_MS ? 'mismatch' : null
  }
  const interval = timerIntervalMs(letter, distro)
  return interval !== null && age >= interval ? 'timer' : null
}

/** One classifier run for every letter saved in WSL; a run in flight is joined, not repeated. */
function runForAllWslLetters(): Promise<void> {
  running ??= (async () => {
    const letters = wslMappedDriveAnswers()
      .filter(({ letter }) => wslMappedDriveLastKnownWslShare(letter) !== null)
      .map(({ letter }) => letter)
    const classifiedBefore = new Map(
      letters.map((letter) => [letter, driveLetterClassifiedAt(letter)])
    )
    const kinds = await classifyDriveLetters(letters, undefined, 0).catch(() => null)
    if (!kinds) {
      return
    }
    for (const letter of letters) {
      // A failed run (it resolves with the old answers) settles nothing: the letter keeps its flags.
      if (driveLetterClassifiedAt(letter) === classifiedBefore.get(letter)) {
        continue
      }
      // The classifier's answer now stands; a key seen again re-arms the vanished-key check.
      seenPersistent.delete(letter)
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

function letterOfPath(path: string): string | null {
  const letter = process.platform === 'win32' ? DRIVE_PATH.exec(path)?.[1]?.toUpperCase() : null
  return letter && letter !== 'C' ? letter : null
}

/**
 * The registry names the mapping the classifier's script reads first. Where a run left another
 * answer (it failed, it ran from before a remap, or it garbled a name), the gate decides on the
 * registry's rather than let reads through on the old share.
 */
function adoptRegistryShare(letter: string, now: number): void {
  registryReads.delete(letter)
  const persistent = readRegistryShare(letter, now)
  const saved = wslMappedDriveLastKnownWslShare(letter)
  if (saved && typeof persistent === 'object' && !sameShare(persistent.share, saved)) {
    rememberWslMappedDriveRead(letter, persistent.share, now)
  }
}

/**
 * A gate about to allow a read on a drive saved as a distro share. A persistent mapping that names
 * another share (or vanished) is classified before answering, so a remap to a stopped distro is
 * refused on this read; a timed run only starts in the background, as the gate fronts editor reads.
 */
export async function confirmWslMappedDriveLetter(
  path: string,
  now: number = Date.now()
): Promise<void> {
  const letter = letterOfPath(path)
  const reason = letter ? dueReason(letter, now) : null
  if (!letter || !reason) {
    return
  }
  if (reason === 'timer') {
    void runForAllWslLetters()
    return
  }
  if (reason === 'mismatch') {
    await runForAllWslLetters()
  }
  adoptRegistryShare(letter, now)
}

/** A synchronous reader of a drive saved as a distro share: the same check, in the background. */
export function recheckWslMappedDriveLetterInBackground(
  path: string,
  now: number = Date.now()
): void {
  const letter = letterOfPath(path)
  const reason = letter ? dueReason(letter, now) : null
  if (!letter || !reason) {
    return
  }
  if (reason === 'adopt') {
    adoptRegistryShare(letter, now)
    return
  }
  void runForAllWslLetters().then(
    () => reason === 'mismatch' && adoptRegistryShare(letter, Date.now())
  )
}
