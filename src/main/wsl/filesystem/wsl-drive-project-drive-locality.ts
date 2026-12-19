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
  classify: (letters: readonly string[], settledSince: number) => Promise<DriveLetterKind[]>
  classifiedAt: (letter: string) => number | undefined
  now: () => number
}

const defaultDeps: DriveLookupDeps = {
  // An answer settled after this lookup began shows any remap; adds asking together share one run.
  classify: (letters, settledSince) =>
    classifyDriveLetters(letters, undefined, Number.POSITIVE_INFINITY, settledSince),
  classifiedAt: (letter) => driveLetterClassifiedAt(letter),
  now: Date.now
}

function localityOf(kind: DriveLetterKind | undefined): DriveLocality {
  if (!kind) {
    return 'unknown'
  }
  return kind.share !== null && parseWslUncPath(kind.share) !== null ? 'wsl' : 'windows'
}

/**
 * Asks Windows for an answer settled after the lookup began. Anything else is undecided: a run
 * that failed or is backing off (an older answer may predate a remap), or a letter Windows won't
 * name without opening it. Undecided pins nothing.
 */
export async function freshDriveKind(
  letter: string,
  deps: DriveLookupDeps = defaultDeps
): Promise<DriveLetterKind | undefined> {
  const startedAt = deps.now()
  const kinds = await deps.classify([letter], startedAt).catch((error: unknown) => {
    console.debug('[wsl] Drive lookup for a new project failed:', error)
    return []
  })
  if ((deps.classifiedAt(letter) ?? -1) < startedAt) {
    return undefined
  }
  return kinds.find((candidate) => candidate.letter === letter)
}

export async function freshDriveLocality(
  letter: string,
  deps: DriveLookupDeps = defaultDeps
): Promise<DriveLocality> {
  return localityOf(await freshDriveKind(letter, deps))
}
