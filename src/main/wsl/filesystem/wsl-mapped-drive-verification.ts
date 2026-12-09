/**
 * Keeps each drive letter's saved answer true without opening the drive: the classifier reads the
 * registry and the connection list, never the share, so a stopped distro stays stopped.
 */
import { getCachedWslDistros } from '../discovery/distro-catalog'
import { wasWslDistroLastSeenRunningSettled } from '../discovery/wsl-background-distro-gate'
import {
  peekWslInstallation,
  readWslInstallation,
  wslServiceRegistryReadable
} from '../discovery/wsl-installation'
import { classifyDriveLetters, driveLetterClassifiedAt } from './drive-letter-kinds'
import {
  isWslMappedDriveLastKnownInWsl,
  wslMappedDriveLastKnownShare
} from './wsl-mapped-drive-last-known'

// A drive remapped after this long is noticed by the next gate that reads a path on it.
const REVERIFY_MAX_AGE_MS = 5 * 60_000
// A letter saved as a distro share is rechecked sooner while some distro may be stopped: the saved
// one runs, so nothing refuses, and a remap to a stopped distro would boot it on every read. One
// classifier run a minute per letter at most, and only while gates keep reading it.
export const WSL_LETTER_RECHECK_MAX_AGE_MS = 60_000
const DRIVE_PATH = /^([A-Za-z]):(?:[\\/]|$)/
const rechecking = new Set<string>()
let dueLetters: string[] = []

/** No WSL here, or it has no distros (cached reads only): no drive can map into one. */
function noWslDistros(installation = peekWslInstallation()): boolean {
  return installation === 'absent' || getCachedWslDistros()?.length === 0
}

function classifyLetters(
  letters: readonly string[],
  maxAgeMs: number = REVERIFY_MAX_AGE_MS
): Promise<void> {
  return classifyDriveLetters(letters, undefined, maxAgeMs).then(
    () => undefined,
    () => undefined
  )
}

/** The letter of a drive-letter path; null for C:, the system drive, which the classifier never asks. */
function letterOf(path: string): string | null {
  const letter = DRIVE_PATH.exec(path)?.[1]?.toUpperCase() ?? null
  return letter === 'C' ? null : letter
}

/** Re-reads where `path`'s drive letter maps when its last classification is older than a few minutes. */
export async function reverifyWslMappedDrive(path: string): Promise<void> {
  const letter = process.platform === 'win32' ? letterOf(path) : null
  if (letter) {
    await classifyDriveLetters([letter], undefined, REVERIFY_MAX_AGE_MS).catch(() => [])
  }
}

/**
 * Whether every distro was seen running in a list probed within the last minute (no new wsl.exe):
 * then a drive remapped to any of them boots nothing, so its letter keeps the slower recheck.
 */
function everyWslDistroSeenRunning(): boolean {
  const distros = getCachedWslDistros()
  return (
    distros !== null &&
    distros.every((distro) =>
      wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_LETTER_RECHECK_MAX_AGE_MS })
    )
  )
}

/**
 * How old `letter`'s classification may get before a gate rechecks it. A letter saved as a distro
 * share: a minute while some distro may be stopped (a remap to it is otherwise never noticed while
 * the saved distro runs), never while every distro runs, since a remap then boots nothing (a remap
 * to a local folder waits for a relaunch or a user act). Every other letter: the max age.
 */
function recheckMaxAgeMs(letter: string): number {
  if (!isWslMappedDriveLastKnownInWsl(letter)) {
    return REVERIFY_MAX_AGE_MS
  }
  return everyWslDistroSeenRunning() ? Number.POSITIVE_INFINITY : WSL_LETTER_RECHECK_MAX_AGE_MS
}

/**
 * A gate about to allow a read on a drive saved as a distro share. While some distro may be
 * stopped, re-reads the letter's mapping first when it is over a minute old, so a remap to a
 * stopped distro is refused on this read; otherwise a remap boots nothing, so it only schedules
 * the background recheck. Joins a classifier run in flight; never reads the drive.
 */
export async function recheckWslMappedDriveNow(path: string): Promise<void> {
  const letter = process.platform === 'win32' ? letterOf(path) : null
  if (!letter || noWslDistros()) {
    return
  }
  if (recheckMaxAgeMs(letter) !== WSL_LETTER_RECHECK_MAX_AGE_MS) {
    recheckWslMappedDriveInBackground(path)
    return
  }
  await classifyDriveLetters([letter], undefined, WSL_LETTER_RECHECK_MAX_AGE_MS).catch(() => [])
}

/**
 * A gate read a path on a drive letter: recheck it in the background past recheckMaxAgeMs, so a
 * remap is gated without a relaunch. Never reads the drive; letters due in the same turn share
 * one run.
 */
export function recheckWslMappedDriveInBackground(
  path: string,
  now: number = Date.now(),
  // Each due letter already passed its own age (a minute or more), so the shortest keeps them all
  // due; one classified by another run since then is skipped by the classifier.
  reverify: (letters: readonly string[]) => Promise<void> = (letters) =>
    classifyLetters(letters, WSL_LETTER_RECHECK_MAX_AGE_MS)
): void {
  const letter = process.platform === 'win32' ? letterOf(path) : null
  const at = letter ? driveLetterClassifiedAt(letter) : undefined
  const maxAgeMs = letter ? recheckMaxAgeMs(letter) : 0
  if (
    !letter ||
    maxAgeMs === Number.POSITIVE_INFINITY ||
    rechecking.has(letter) ||
    (at !== undefined && now - at < maxAgeMs) ||
    noWslDistros()
  ) {
    return
  }
  rechecking.add(letter)
  dueLetters.push(letter)
  if (dueLetters.length > 1) {
    return
  }
  queueMicrotask(() => {
    const letters = dueLetters
    dueLetters = []
    // With no install verdict yet, the service queries come first: a host without WSL never classifies.
    const run =
      peekWslInstallation() === null
        ? readWslInstallation().then((found) =>
            noWslDistros(found) ? undefined : reverify(letters)
          )
        : reverify(letters)
    void run.catch(() => undefined).finally(() => letters.forEach((due) => rechecking.delete(due)))
  })
}

/**
 * Launch: a project or folder's letter with no saved answer, or one whose last lookup failed, is
 * classified before any scan can read it, since the gates only know a drive maps into WSL from
 * that answer. Every other letter (answered ones, and those only worktree records or terminal tabs
 * name) is classified in the same run without waiting (a drive remapped while Orca was closed).
 * Only a host whose registry shows WSL, or can't be read, waits: elsewhere no drive can map into
 * a distro, so readiness never waits on the service queries that would prove it.
 */
export async function classifyProjectDriveLetters(
  projectPaths: readonly string[],
  otherPaths: readonly string[] = []
): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  const lettersOf = (paths: readonly string[]): string[] =>
    paths.map(letterOf).filter((letter) => letter !== null)
  const letters = [...new Set([...lettersOf(projectPaths), ...lettersOf(otherPaths)])]
  if (letters.length === 0) {
    return
  }
  const unsettled = (letter: string): boolean => {
    const known = wslMappedDriveLastKnownShare(letter)
    return !known || known.lookup === 'failed'
  }
  const installation = peekWslInstallation()
  // An unreadable registry can't rule WSL out: ask the services, as an unanswered drive may map there.
  const mayHaveWsl =
    installation === 'present' || (installation !== 'absent' && !wslServiceRegistryReadable())
  if (mayHaveWsl && lettersOf(projectPaths).some(unsettled)) {
    if (!noWslDistros(await readWslInstallation())) {
      await classifyLetters(letters)
    }
    return
  }
  // Every project letter is answered, or WSL isn't known here: nothing a read needs waits on this.
  void readWslInstallation().then(
    (found) => (noWslDistros(found) ? undefined : classifyLetters(letters)),
    () => undefined
  )
}
