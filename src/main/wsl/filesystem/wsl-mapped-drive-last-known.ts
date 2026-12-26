/**
 * Each drive letter's last settled answer from any lookup: the WSL share it maps to, or nowhere.
 * Background paths read only these, never a drive (a mapped share's read can boot its distro).
 */
import {
  heldWslMappedDrives,
  isWslShare,
  lastKnownWslMappedDrives,
  type WslMappedDriveAnswer
} from './wsl-mapped-drive-last-known-read'

export {
  isWslBackedPath,
  isWslMappedDriveLastKnownAbsent,
  isWslMappedDriveLastKnownInWsl,
  wslMappedDriveDistroForPath,
  wslMappedDriveLastKnownShare,
  wslMappedDriveLastKnownWslShare,
  type WslMappedDriveAnswer,
  type WslMappedDriveLookup
} from './wsl-mapped-drive-last-known-read'

type Known = Omit<WslMappedDriveAnswer, 'letter'>

const lastKnown = lastKnownWslMappedDrives
// Told every changed answer, so a restart knows a drive without reading it.
let answerSink: ((answers: WslMappedDriveAnswer[]) => void) | null = null
let settledListeners: (() => void)[] = []

function settle(key: string, known: Known): void {
  heldWslMappedDrives.delete(key)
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
  heldWslMappedDrives.delete(key)
  if (isWslShare(lastKnown.get(key)?.share ?? null)) {
    return true
  }
  settle(key, { share: null, at, lookup: 'read', absent: true })
  return false
}

/**
 * Windows couldn't say what is at the letter now. The mapping saved in Windows, else the last
 * answer, stays as a guess when it is in WSL; `hold` keeps reads waiting until Windows answers.
 */
export function rememberWslMappedDriveUnanswered(
  key: string,
  saved: string | null,
  at: number,
  hold: boolean
): void {
  const share = [saved, lastKnown.get(key)?.share ?? null].find(isWslShare)
  if (!share) {
    rememberWslMappedDriveFailure(key, at)
    return
  }
  settle(key, { share: share.replace(/[\\/]+$/, ''), at, lookup: 'failed' })
  if (hold) {
    heldWslMappedDrives.add(key)
  }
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
  for (const { letter, share, at, lookup, absent } of answers) {
    const key = letter.toUpperCase()
    if (!lastKnown.has(key)) {
      lastKnown.set(key, {
        share,
        at,
        ...(lookup ? { lookup } : {}),
        ...(absent ? { absent } : {})
      })
    }
  }
}
