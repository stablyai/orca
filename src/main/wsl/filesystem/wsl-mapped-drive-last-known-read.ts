/**
 * The read side of each drive letter's last settled answer, kept apart so the access gate (loaded by
 * worker threads) carries no lookup or persistence code. Writers live in wsl-mapped-drive-last-known.
 */
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { recheckWslMappedDriveLetterFromGate } from './wsl-mapped-drive-gate-checks'

/**
 * `read`: Windows answered; `failed`: the lookup errored, or gave no answer. A share beside `failed`
 * is only a guess: it gates reads, but names the drive for nothing else. Absent on older answers.
 */
export type WslMappedDriveLookup = 'read' | 'failed'

/** A letter's settled answer: the share it maps to (null: nowhere), when, and how it was learned. */
export type WslMappedDriveAnswer = {
  letter: string
  share: string | null
  at: number
  lookup?: WslMappedDriveLookup
  /** Windows had nothing at the letter; unset on older answers. */
  absent?: true
}

type Known = Omit<WslMappedDriveAnswer, 'letter'>

/** Every letter's last answer; only wsl-mapped-drive-last-known writes it. */
export const lastKnownWslMappedDrives = new Map<string, Known>()
const lastKnown = lastKnownWslMappedDrives

/**
 * Letters Windows gave no answer for, with a guess in WSL: background reads wait whether or not the
 * guessed distro runs, as the drive may lead to a stopped one now. This session only.
 */
export const heldWslMappedDrives = new Set<string>()

export function isWslMappedDriveHeld(path: string): boolean {
  const letter = /^([A-Za-z]):(?:[\\/]|$)/.exec(path)?.[1]
  return letter !== undefined && heldWslMappedDrives.has(letter.toUpperCase())
}

export function isGuessedWslMappedDriveAnswer({ share, lookup }: Omit<Known, 'at'>): boolean {
  return share !== null && lookup === 'failed'
}

export function isWslShare(share: string | null): share is string {
  return share !== null && parseWslUncPath(share) !== null
}

/**
 * The letter's last answer, never read here; null before any lookup of it settled, when only a
 * guess is left, when it is older than `maxAgeMs`, or dated after `now` (a clock that moved back can't vouch for it).
 */
export function wslMappedDriveLastKnownShare(
  letter: string,
  maxAgeMs = Number.POSITIVE_INFINITY,
  now: number = Date.now()
): { share: string | null; lookup?: WslMappedDriveLookup } | null {
  const known = lastKnown.get(letter.toUpperCase())
  return known &&
    !isGuessedWslMappedDriveAnswer(known) &&
    known.at <= now &&
    now - known.at < maxAgeMs
    ? { share: known.share, lookup: known.lookup }
    : null
}

/**
 * The WSL share the letter's last answer maps into, of any age or date: a clock that moved back
 * must not turn a stopped distro's drive into one a background read may open.
 */
export function wslMappedDriveLastKnownWslShare(letter: string): string | null {
  const share = lastKnown.get(letter.toUpperCase())?.share ?? null
  return isWslShare(share) ? share : null
}

/** Whether the path's letter had no drive at its last answer, so it says nothing about a later one. */
export function isWslMappedDriveLastKnownAbsent(path: string): boolean {
  const letter = wslMappedDriveLetterForCheck(path)
  return letter !== null && lastKnown.get(letter)?.absent === true
}

/** Windows never said where the path's letter leads. Nowhere, or outside WSL, is an answer. */
export function isWslMappedDriveUnanswered(path: string): boolean {
  const letter = wslMappedDriveLetterForCheck(path)
  if (letter === null) {
    return false
  }
  const known = lastKnown.get(letter)
  return !known || (known.share === null && known.lookup === 'failed')
}

/** Drive letters subject to WSL mapping checks; the system drive is always local. */
export function wslMappedDriveLetterForCheck(path: string): string | null {
  const letter = /^([A-Za-z]):(?:[\\/]|$)/.exec(path)?.[1]?.toUpperCase() ?? null
  return letter === systemDriveLetter() ? null : letter
}

// Windows may live on another drive, leaving C: free to map into WSL.
function systemDriveLetter(): string {
  return /^([A-Za-z]):$/.exec(process.env.SystemDrive ?? '')?.[1]?.toUpperCase() ?? 'C'
}

/** Whether the letter's last answer, of any age or date, maps into WSL. */
export function isWslMappedDriveLastKnownInWsl(letter: string): boolean {
  return wslMappedDriveLastKnownWslShare(letter) !== null
}

/**
 * The distro a drive-letter path's last answer maps into, or null. Never reads the drive, so a
 * background touch can be gated like a `\\wsl.localhost` path before it boots a stopped distro.
 */
export function wslMappedDriveDistroForPath(path: string): string | null {
  if (process.platform !== 'win32' || lastKnown.size === 0) {
    return null
  }
  const letter = /^([A-Za-z]):(?:[\\/]|$)/.exec(path)?.[1]
  const share = letter ? (lastKnown.get(letter.toUpperCase())?.share ?? null) : null
  return share ? (parseWslUncPath(share)?.distro ?? null) : null
}

/**
 * A `\\wsl.localhost` path, or one on a drive letter last known to map into a distro. A true from
 * the drive's answer rechecks it in the background (throttled, never opening the drive), so a
 * drive remapped to a local folder mid-session stops answering true.
 */
export function isWslBackedPath(path: string): boolean {
  if (parseWslUncPath(path) !== null) {
    return true
  }
  if (wslMappedDriveDistroForPath(path) === null) {
    return false
  }
  recheckWslMappedDriveLetterFromGate(path)
  return true
}
