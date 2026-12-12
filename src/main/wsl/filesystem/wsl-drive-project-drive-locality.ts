// Whether a new project's drive letter is a Windows drive, asked fresh: a letter mapped into a distro
// a moment ago (`net use W: \\wsl.localhost\…`) has no last-known answer yet, and pinning it to
// Windows would put the distro's own files on the bridge.
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  classifyDriveLetters,
  driveLetterBackoffRemainingMs,
  driveLetterClassifiedAt,
  type DriveLetterKind
} from './drive-letter-kinds'

export type DriveLocality = 'windows' | 'wsl' | 'unknown'

const DRIVE_LETTER = /^([A-Za-z]):[\\/]/

/** Known without a lookup: C: is always this computer's; any other letter needs one. */
export function knownDriveLocality(path: string): DriveLocality {
  return DRIVE_LETTER.exec(path)?.[1]?.toUpperCase() === 'C' ? 'windows' : 'unknown'
}

/** The non-C drive letter a fresh lookup must answer before the project is pinned; null for C: or none. */
export function driveLetterToLookUp(path: string): string | null {
  const letter = DRIVE_LETTER.exec(path)?.[1]?.toUpperCase()
  return letter && letter !== 'C' ? letter : null
}

export type DriveLookupDeps = {
  classify: (letters: readonly string[]) => Promise<DriveLetterKind[]>
  classifiedAt: (letter: string) => number | undefined
  backoffRemainingMs: () => number
  now: () => number
}

/** `retryInMs`: the lookup was not asked (backing off) and knew nothing; ask once more after that wait. */
export type DriveLookup = { locality: DriveLocality; retryInMs: number | null }

const defaultDeps: DriveLookupDeps = {
  // maxAge 0: a remap since the last answer must show; the lookup never opens the drive.
  classify: (letters) => classifyDriveLetters(letters, undefined, 0),
  classifiedAt: (letter) => driveLetterClassifiedAt(letter),
  backoffRemainingMs: () => driveLetterBackoffRemainingMs(),
  now: Date.now
}

function localityOf(kind: DriveLetterKind | undefined): DriveLocality {
  if (!kind) {
    return 'unknown'
  }
  return kind.share !== null && parseWslUncPath(kind.share) !== null ? 'wsl' : 'windows'
}

/**
 * Asks Windows now. While a failed run backs off, the letter's last-known answer stands (never a
 * guess); with none, the lookup is undecided and says when to ask again. A letter Windows won't
 * name without opening it stays undecided.
 */
export async function freshDriveLocality(
  letter: string,
  deps: DriveLookupDeps = defaultDeps
): Promise<DriveLookup> {
  const startedAt = deps.now()
  const kinds = await deps.classify([letter]).catch(() => [])
  const locality = localityOf(kinds.find((candidate) => candidate.letter === letter))
  if ((deps.classifiedAt(letter) ?? -1) >= startedAt || locality !== 'unknown') {
    return { locality, retryInMs: null }
  }
  const wait = deps.backoffRemainingMs()
  return { locality, retryInMs: wait > 0 ? wait : null }
}
