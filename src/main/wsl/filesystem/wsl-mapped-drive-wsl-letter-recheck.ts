/**
 * Notices a drive letter saved as a distro share being remapped mid-session (to another distro's
 * share, or off WSL) without ever opening the drive. A persistent mapping is compared in-process
 * against HKCU\Network\<letter>\RemotePath, the value `net use /persistent:yes` and Explorer's
 * "Reconnect at sign-in" write, so no process runs until it differs; a gate then waits for that
 * run. A session-only mapping or a subst can leave that key as it was, or has none: those are
 * caught only by a timed check in the background (in-process while the key matches, else a
 * classifier run), and only while another distro may be stopped, since a remap to a running distro
 * boots nothing.
 */
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { getCachedWslDistros } from '../discovery/distro-catalog'
import { peekConfirmedRunningWslDistrosObservation } from '../discovery/wsl-running-distro-cache'
import { peekWslInstallation } from '../discovery/wsl-installation'
import {
  classifyDriveLetters,
  driveLetterAskedAt,
  driveLetterClassifiedAt,
  settleDriveConnection
} from './drive-letter-kinds'
import {
  readWindowsDriveConnections,
  type WindowsDriveConnection
} from './windows-drive-connections'
import {
  wslMappedDriveAnswers,
  wslMappedDriveLastKnownWslShare
} from './wsl-mapped-drive-last-known'
import {
  isWslMappedDriveHeld,
  isWslShare,
  wslMappedDriveLetterForCheck
} from './wsl-mapped-drive-last-known-read'
import { noWslForMappedDrives } from './wsl-mapped-drive-verification'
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

type RegistryRead = { share: string } | 'absent' | 'unreadable'
type Registry = ReturnType<typeof loadWindowsNativeRegistry>

// Undefined until loaded; null when the addon is missing, so a read never retries resolving it.
let registry: Registry | null | undefined
// Consecutive timed runs in which the classifier named no drive at the letter (a dropped mapping).
const misses = new Map<string, number>()
let running: Promise<void> | null = null
const registryReads = new Map<string, { read: RegistryRead; at: number; unavailable?: boolean }>()
// Letters whose persistent mapping was seen since their last run: its key vanishing is a remap
// (`net use L: /delete`, then a subst or a session-only mapping) even where the timer never runs.
const seenPersistent = new Set<string>()
// The registry share this logon's own mapping of a letter overruled: no reason to ask again.
const overruled = new Map<string, string>()
// One in-process question per letter; a read that overlaps it waits for the same answer.
const asking = new Map<string, Promise<void>>()

/** A letter Windows gave no answer for is asked about again by the next read, but not in a loop. */
const REASK_MS = 1_000

/** A relaunch restores many terminals on one letter: they share one question this long. */
const RESTORE_ASK_TTL_MS = 10_000
const restoreAsks = new Map<string, { at: number; answered: Promise<void> }>()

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
  // Slow authorization may outlive a registry poll. Keep the same fallback only until recheck.
  const unavailable =
    cached?.unavailable &&
    now >= cached.at &&
    now - (driveLetterAskedAt(letter) ?? 0) < MISMATCH_RERUN_MS &&
    typeof read === 'object' &&
    typeof cached.read === 'object' &&
    read.share === cached.read.share
  registryReads.set(letter, { read, at: now, unavailable })
  return read
}

/**
 * Whether two spellings name one share: either UNC host, the distro in any case, and the Linux path
 * with or without a trailing slash (a user act saves the resolved spelling, not the registry's).
 */
export function sameShare(left: string, right: string): boolean {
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

type DueReason = 'mismatch' | 'session' | 'timer' | null

/**
 * Whether `letter`, saved as a distro share, is due a classifier run now: `mismatch` when its
 * persistent mapping names another share or has vanished since seen, `session` when only Windows
 * need be asked, in-process (another share right after a run, or the same one for a while), `timer`
 * when this logon's own mapping is the answer and its timer is up.
 */
function dueReason(letter: string, now: number): DueReason {
  const saved = wslMappedDriveLastKnownWslShare(letter)
  if (saved && isWslMappedDriveHeld(`${letter}:`)) {
    const askedAt = driveLetterAskedAt(letter) ?? 0
    return asking.has(letter) || now - askedAt >= REASK_MS || now < askedAt ? 'session' : null
  }
  const distro = saved ? parseWslUncPath(saved)?.distro : undefined
  // A held-stopped saved distro is already refused; its refusal re-verifies on its own cadence.
  if (!saved || !distro || isWslDistroStoppedHeld(distro)) {
    return null
  }
  const at = driveLetterAskedAt(letter)
  const age = at === undefined ? Number.POSITIVE_INFINITY : now - at
  const persistent = readRegistryShare(letter, now)
  if (typeof persistent === 'object') {
    seenPersistent.add(letter)
    if (sameShare(persistent.share, saved)) {
      const interval = timerIntervalMs(letter, distro)
      return interval !== null && age >= interval ? 'session' : null
    }
    if (overruled.get(letter) !== persistent.share) {
      // Just classified, yet the registry differs (this logon maps the drive elsewhere, or it was
      // remapped while that run was in flight): ask Windows rather than run again so soon.
      return age >= MISMATCH_RERUN_MS ? 'mismatch' : 'session'
    }
  }
  if (persistent === 'absent' && seenPersistent.has(letter)) {
    return age >= MISMATCH_RERUN_MS ? 'mismatch' : null
  }
  const interval = timerIntervalMs(letter, distro)
  return interval !== null && age >= interval ? 'timer' : null
}

/** Refreshes the cached registry observation when due. Windows must confirm a changed mapping. */
export function wslMappedDrivePendingConfirmation(letter: string): string | null {
  const reason = dueReason(letter, Date.now())
  const observation = registryReads.get(letter)
  if (reason !== 'mismatch' && (reason !== 'session' || observation?.unavailable)) {
    return null
  }
  const read = observation?.read
  return typeof read === 'object' ? read.share : (read ?? 'unreadable')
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
    registryReads.clear()
    if (!kinds) {
      return
    }
    for (const letter of letters) {
      const classifiedAt = driveLetterClassifiedAt(letter)
      // A run that failed or got no answer settles nothing: the letter keeps its flags.
      if (classifiedAt === undefined || classifiedAt === classifiedBefore.get(letter)) {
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
  return process.platform === 'win32' ? wslMappedDriveLetterForCheck(path) : null
}

/** Asks Windows, in-process, what this logon has at the letter, and settles it on the answer. */
function askWindows(letter: string, now: number): Promise<void> {
  const current = asking.get(letter)
  if (current) {
    return current
  }
  const ask = (async () => {
    const connection = (await readWindowsDriveConnections([letter])).get(letter) ?? 'unanswered'
    settleAnswer(letter, connection, now)
  })().finally(() => asking.delete(letter))
  asking.set(letter, ask)
  return ask
}

function savedMapping(letter: string, now: number): string | null {
  const persistent = readRegistryShare(letter, now)
  return typeof persistent === 'object' ? persistent.share : null
}

function settleAnswer(letter: string, connection: WindowsDriveConnection, now: number): void {
  const saved = savedMapping(letter, now)
  const observation = registryReads.get(letter)
  if (observation) {
    // Let this registry observation stand when Windows cannot answer at all in this session.
    observation.unavailable = connection === 'unavailable'
  }
  if (saved && (typeof connection === 'object' || connection === 'local')) {
    overruled.set(letter, saved)
  } else {
    overruled.delete(letter)
  }
  settleDriveConnection(letter, connection, saved, now)
}

/**
 * Before a terminal nobody asked for starts on a drive letter: asks Windows where it leads now, as
 * its saved answer may predate a remap. Never opens the drive, and waits at most 2 seconds.
 */
export async function askWindowsBeforeDriveRestore(
  path: string,
  now: number = Date.now()
): Promise<void> {
  const letter = letterOfPath(path)
  if (!letter || noWslForMappedDrives()) {
    return
  }
  const last = restoreAsks.get(letter)
  if (last && now >= last.at && now - last.at < RESTORE_ASK_TTL_MS) {
    return last.answered
  }
  const answered = (async () => {
    const connection = (await readWindowsDriveConnections([letter])).get(letter) ?? 'unanswered'
    if (typeof connection !== 'object' && connection !== 'local') {
      const saved = savedMapping(letter, now)
      const useful =
        connection === 'absent'
          ? saved !== null
          : connection !== 'unavailable' &&
            (isWslShare(saved) || wslMappedDriveLastKnownWslShare(letter) !== null)
      // Nothing new about the letter: its saved answer stands, and the rechecks stay due.
      if (!useful) {
        return
      }
    }
    settleAnswer(letter, connection, now)
  })()
  restoreAsks.set(letter, { at: now, answered })
  return answered
}

/** After a run: the registry may still name another share (the run failed, or began before a remap). */
async function askIfRegistryDiffers(letter: string, now: number): Promise<void> {
  const persistent = readRegistryShare(letter, now)
  const last = wslMappedDriveLastKnownWslShare(letter)
  if (last && typeof persistent === 'object' && !sameShare(persistent.share, last)) {
    await askWindows(letter, now)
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
  if (reason === 'session') {
    await askWindows(letter, now)
    return
  }
  await runForAllWslLetters()
  await askIfRegistryDiffers(letter, now)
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
  if (reason === 'session') {
    void askWindows(letter, now)
    return
  }
  void runForAllWslLetters().then(() =>
    reason === 'mismatch' ? askIfRegistryDiffers(letter, Date.now()) : undefined
  )
}
