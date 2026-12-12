// Whether a new project's drive letter is a Windows drive, asked fresh: a letter mapped into a distro
// a moment ago (`net use W: \\wsl.localhost\…`) has no last-known answer yet, and pinning it to
// Windows would put the distro's own files on the bridge.
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  classifyDriveLetters,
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
  now: () => number
}

const defaultDeps: DriveLookupDeps = {
  // maxAge 0: a remap since the last answer must show; the lookup never opens the drive.
  classify: (letters) => classifyDriveLetters(letters, undefined, 0),
  classifiedAt: (letter) => driveLetterClassifiedAt(letter),
  now: Date.now
}

/** 'unknown' when this lookup didn't settle the letter (backing off, unnamed): then nothing is pinned. */
export async function freshDriveLocality(
  letter: string,
  deps: DriveLookupDeps = defaultDeps
): Promise<DriveLocality> {
  const startedAt = deps.now()
  const kinds = await deps.classify([letter]).catch(() => [])
  if ((deps.classifiedAt(letter) ?? -1) < startedAt) {
    return 'unknown'
  }
  const kind = kinds.find((candidate) => candidate.letter === letter)
  if (!kind) {
    return 'unknown'
  }
  return kind.share !== null && parseWslUncPath(kind.share) !== null ? 'wsl' : 'windows'
}
