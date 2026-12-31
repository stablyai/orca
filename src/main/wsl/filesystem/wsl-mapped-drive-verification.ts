/**
 * Keeps each drive letter's saved answer true without opening the drive: the classifier reads the
 * registry and this logon's drive names, never the share, so a stopped distro stays stopped.
 */
import { getCachedWslDistros } from '../discovery/distro-catalog'
import {
  peekWslInstallation,
  readWslInstallation,
  wslServiceRegistryReadable
} from '../discovery/wsl-installation'
import { classifyDriveLetters, driveLetterClassifiedAt } from './drive-letter-kinds'
import { wslMappedDriveLastKnownShare } from './wsl-mapped-drive-last-known'
import {
  isWslBackedPath,
  isWslShare,
  wslMappedDriveLetterForCheck
} from './wsl-mapped-drive-last-known-read'

// A drive remapped after this long is noticed by the next gate that reads a path on it.
const REVERIFY_MAX_AGE_MS = 5 * 60_000
const rechecking = new Set<string>()
let dueLetters: string[] = []

/** No WSL here, or it has no distros (cached reads only): no drive can map into one. */
function noWslDistros(installation = peekWslInstallation()): boolean {
  return installation === 'absent' || getCachedWslDistros()?.length === 0
}

/**
 * Cached reads only, never a spawn: true when no drive here can map into a distro. Either WSL is
 * absent, or its verdict is still pending while the registry shows no WSL service. A cached empty
 * distro list doesn't count: a distro added since would be ignored until something re-lists.
 */
export function noWslForMappedDrives(): boolean {
  return !mayHaveWsl(peekWslInstallation())
}

/** Verify the whole search path together. Even a stat on a WSL share can start its distro. */
export async function windowsSearchPathMayReachWsl(paths: readonly string[]): Promise<boolean> {
  if (paths.some(isWslBackedPath)) {
    return true
  }
  const letters = paths.map(wslMappedDriveLetterForCheck).filter((letter) => letter !== null)
  if (!letters.length || noWslForMappedDrives()) {
    return false
  }
  const startedAt = Date.now()
  await classifyDriveLetters(letters, undefined, REVERIFY_MAX_AGE_MS, startedAt)
  return letters.some((letter) => {
    if ((driveLetterClassifiedAt(letter) ?? -1) < startedAt) {
      return true
    }
    const answer = wslMappedDriveLastKnownShare(letter, REVERIFY_MAX_AGE_MS)
    return answer?.lookup !== 'read' || isWslShare(answer.share)
  })
}

// An unreadable registry can't rule WSL out: an unanswered drive may map there.
function mayHaveWsl(installation: ReturnType<typeof peekWslInstallation>): boolean {
  return installation === 'present' || (installation !== 'absent' && !wslServiceRegistryReadable())
}

/** Re-reads where letters classified more than a few minutes ago map; never opens a drive. */
export function reverifyWslMappedDriveLetters(letters: readonly string[]): Promise<void> {
  return classifyDriveLetters(letters, undefined, REVERIFY_MAX_AGE_MS).then(
    () => undefined,
    () => undefined
  )
}

/** Re-reads where `path`'s drive letter maps when its last classification is older than a few minutes. */
export async function reverifyWslMappedDrive(path: string): Promise<void> {
  const letter = process.platform === 'win32' ? wslMappedDriveLetterForCheck(path) : null
  if (letter) {
    await classifyDriveLetters([letter], undefined, REVERIFY_MAX_AGE_MS).catch(() => [])
  }
}

/**
 * A gate read a path on a drive saved as outside WSL (or never classified): recheck it in the
 * background past the max age, so a drive remapped into WSL is gated without a relaunch. Letters
 * due in the same turn share one classifier run.
 */
export function recheckWslMappedDriveInBackground(
  path: string,
  now: number = Date.now(),
  reverify: (letters: readonly string[]) => Promise<void> = reverifyWslMappedDriveLetters
): void {
  const letter = process.platform === 'win32' ? wslMappedDriveLetterForCheck(path) : null
  const at = letter ? driveLetterClassifiedAt(letter) : undefined
  if (
    !letter ||
    rechecking.has(letter) ||
    (at !== undefined && now - at < REVERIFY_MAX_AGE_MS) ||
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
  const uniqueLetters = new Set<string>()
  const addLetters = (paths: readonly string[]): void => {
    for (const path of paths) {
      const letter = wslMappedDriveLetterForCheck(path)
      if (letter !== null) {
        uniqueLetters.add(letter)
      }
    }
  }
  addLetters(projectPaths)
  const projectLetters = [...uniqueLetters]
  addLetters(otherPaths)
  const letters = [...uniqueLetters]
  if (letters.length === 0) {
    return
  }
  const unsettled = (letter: string): boolean => {
    const known = wslMappedDriveLastKnownShare(letter)
    return !known || known.lookup === 'failed'
  }
  // An unreadable registry can't rule WSL out: ask the services, as an unanswered drive may map there.
  if (mayHaveWsl(peekWslInstallation()) && projectLetters.some(unsettled)) {
    if (!noWslDistros(await readWslInstallation())) {
      await reverifyWslMappedDriveLetters(letters)
    }
    return
  }
  // Every project letter is answered, or WSL isn't known here: nothing a read needs waits on this.
  void readWslInstallation().then(
    (found) => (noWslDistros(found) ? undefined : reverifyWslMappedDriveLetters(letters)),
    () => undefined
  )
}
