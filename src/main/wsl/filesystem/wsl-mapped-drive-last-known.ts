/**
 * Each drive letter's last settled answer from any lookup: the WSL share it maps to, or nowhere.
 * Background paths read only these, never a drive (a mapped share's read can boot its distro).
 */
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

/** `read`: Windows answered; `failed`: the lookup errored. Absent on answers saved before either. */
export type WslMappedDriveLookup = 'read' | 'failed'

/** A letter's settled answer: the share it maps to (null: nowhere), when, and how it was learned. */
export type WslMappedDriveAnswer = {
  letter: string
  share: string | null
  at: number
  lookup?: WslMappedDriveLookup
}

type Known = Omit<WslMappedDriveAnswer, 'letter'>

const lastKnown = new Map<string, Known>()
// Told every changed answer, so a restart knows a drive without reading it.
let answerSink: ((answers: WslMappedDriveAnswer[]) => void) | null = null
let settledListeners: (() => void)[] = []

function isWslShare(share: string | null): share is string {
  return share !== null && parseWslUncPath(share) !== null
}

function settle(key: string, known: Known): void {
  lastKnown.set(key, known)
  answerSink?.(wslMappedDriveAnswers())
  const listeners = settledListeners
  settledListeners = []
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      console.warn('[wsl] Mapped-drive answer listener failed:', error)
    }
  }
}

/** A lookup's answer: the drive root's final path, kept as a share only inside WSL. */
export function rememberWslMappedDriveRead(key: string, real: string, at: number): string | null {
  const share = isWslShare(real) ? real.replace(/[\\/]+$/, '') : null
  settle(key, { share, at, lookup: 'read' })
  return share
}

/**
 * A failed lookup: maps nowhere, unless the letter was last known in WSL. A WSL share that fails
 * to answer (its distro stopped, say) is not proof it moved, so that answer stands; true then.
 */
export function rememberWslMappedDriveFailure(key: string, at: number): boolean {
  if (isWslShare(lastKnown.get(key)?.share ?? null)) {
    return true
  }
  settle(key, { share: null, at, lookup: 'failed' })
  return false
}

/**
 * No drive at the letter now (or a CD or RAM disk): maps nowhere, unless last known in WSL, of any
 * date. A reboot drops a session-only mapping until it is re-mapped, so that answer stands; true then.
 */
export function rememberWslMappedDriveAbsent(key: string, at: number): boolean {
  if (isWslShare(lastKnown.get(key)?.share ?? null)) {
    return true
  }
  settle(key, { share: null, at, lookup: 'read' })
  return false
}

export function setWslMappedDriveAnswerSink(
  sink: ((answers: WslMappedDriveAnswer[]) => void) | null
): void {
  answerSink = sink
}

/** Calls `listener` once, when the next lookup settles; returns the cancel. */
export function onNextWslMappedDriveAnswer(listener: () => void): () => void {
  settledListeners.push(listener)
  return () => {
    settledListeners = settledListeners.filter((other) => other !== listener)
  }
}

export function wslMappedDriveAnswers(): WslMappedDriveAnswer[] {
  return [...lastKnown].map(([letter, known]) => ({ letter, ...known }))
}

/** Seeds answers read from disk; one already settled in this run is newer and wins. */
export function seedWslMappedDriveAnswers(answers: readonly WslMappedDriveAnswer[]): void {
  for (const { letter, share, at, lookup } of answers) {
    const key = letter.toUpperCase()
    if (!lastKnown.has(key)) {
      lastKnown.set(key, lookup ? { share, at, lookup } : { share, at })
    }
  }
}

/**
 * The letter's last answer, never read here; null before any lookup of it settled, when it is
 * older than `maxAgeMs`, or dated after `now` (a clock that moved back can't vouch for it).
 */
export function wslMappedDriveLastKnownShare(
  letter: string,
  maxAgeMs = Number.POSITIVE_INFINITY,
  now: number = Date.now()
): { share: string | null; lookup?: WslMappedDriveLookup } | null {
  const known = lastKnown.get(letter.toUpperCase())
  return known && known.at <= now && now - known.at < maxAgeMs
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

/** A `\\wsl.localhost` path, or one on a drive letter last known to map into a distro. */
export function isWslBackedPath(path: string): boolean {
  return parseWslUncPath(path) !== null || wslMappedDriveDistroForPath(path) !== null
}
