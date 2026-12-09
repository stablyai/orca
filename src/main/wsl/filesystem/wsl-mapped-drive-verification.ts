/**
 * Keeps each drive letter's saved answer true without opening the drive: the classifier reads the
 * registry and the connection list, never the share, so a stopped distro stays stopped.
 */
import { getCachedWslDistros } from '../discovery/distro-catalog'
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
// A letter saved as a distro share is rechecked sooner: while the saved distro runs nothing refuses,
// so a remap to another (stopped) distro would boot it on every read until the answer changes.
// One classifier run a minute per letter at most, and only while gates keep reading it.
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
 * A gate read a path on a drive letter: recheck it in the background, so a remap is gated without a
 * relaunch. A letter saved as outside WSL (or never classified) waits out the max age; one saved
 * as a distro share only a minute, since a remap to another distro is otherwise never noticed
 * while the saved one runs. Never reads the drive; letters due in the same turn share one run.
 */
export function recheckWslMappedDriveInBackground(
  path: string,
  now: number = Date.now(),
  reverify: (letters: readonly string[]) => Promise<void> = (letters) =>
    classifyLetters(letters, WSL_LETTER_RECHECK_MAX_AGE_MS)
): void {
  const letter = process.platform === 'win32' ? letterOf(path) : null
  const at = letter ? driveLetterClassifiedAt(letter) : undefined
  const maxAgeMs =
    letter && isWslMappedDriveLastKnownInWsl(letter)
      ? WSL_LETTER_RECHECK_MAX_AGE_MS
      : REVERIFY_MAX_AGE_MS
  if (
    !letter ||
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
