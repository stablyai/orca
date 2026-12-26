/**
 * Which share each drive letter maps to, as main last answered, for the move's entry points. Render
 * reads only the stored answer; an effect refreshes it, so a menu opened again shows its item at
 * once while a stale answer is checked in the background.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'

const REFRESH_AFTER_MS = 60_000
const DRIVE_PATH = /^([A-Za-z]):[\\/]/

type Entry = { share: string | null; at: number }

let entries: ReadonlyMap<string, Entry> = new Map()
const listenersByLetter = new Map<string, Set<() => void>>()
const inFlight = new Set<string>()

export function subscribeWslMappedDriveShare(
  letter: string | null,
  listener: () => void
): () => void {
  if (!letter || letter === 'C') {
    return () => {}
  }
  const listeners = listenersByLetter.get(letter) ?? new Set<() => void>()
  listenersByLetter.set(letter, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      listenersByLetter.delete(letter)
    }
  }
}

const snapshot = (): ReadonlyMap<string, Entry> => entries

type DriveAnswer = { letter: string; share: string | null }

/** A malformed reply settles like a failed one, so its letters aren't left unanswered. */
function wellFormedAnswers(reply: unknown): DriveAnswer[] {
  if (!Array.isArray(reply)) {
    return []
  }
  return reply.filter(
    (answer: unknown): answer is DriveAnswer =>
      typeof answer === 'object' &&
      answer !== null &&
      'letter' in answer &&
      typeof answer.letter === 'string' &&
      'share' in answer &&
      (answer.share === null || typeof answer.share === 'string')
  )
}

/**
 * Asks main again about each letter with no answer yet or an answer older than a minute. The due
 * letters share one request, so main classifies every cold letter in one run.
 */
export function refreshWslMappedDriveShares(
  letters: readonly string[],
  now: number = Date.now()
): void {
  const due = [...new Set(letters)].filter((letter) => {
    // C: is never mapped to a share (main never classifies it), so it isn't asked about.
    if (letter === 'C') {
      return false
    }
    const entry = entries.get(letter)
    return !inFlight.has(letter) && !(entry && now - entry.at < REFRESH_AFTER_MS)
  })
  if (due.length === 0) {
    return
  }
  due.forEach((letter) => inFlight.add(letter))
  // Never reads the drive: a render must not boot the distro a stopped drive maps into. A web
  // client has no drive bridge; its throw lands in the catch.
  void Promise.resolve()
    .then(() => window.api.wslDriveProject.mappedDrives(due))
    .then(wellFormedAnswers)
    .catch(() => [])
    .then((answers) => {
      const at = Date.now()
      const next = new Map(entries)
      const notify = new Set<() => void>()
      for (const letter of due) {
        const share = answers.find((answer) => answer.letter.toUpperCase() === letter)?.share
        next.set(letter, { share: share ?? null, at })
        if ((entries.get(letter)?.share ?? null) !== (share ?? null)) {
          listenersByLetter.get(letter)?.forEach((listener) => notify.add(listener))
        }
      }
      entries = next
      notify.forEach((listener) => listener())
    })
    .finally(() => due.forEach((letter) => inFlight.delete(letter)))
}

export function refreshWslMappedDriveShare(letter: string, now: number = Date.now()): void {
  refreshWslMappedDriveShares([letter], now)
}

/** The share the drive of a drive-letter `path` maps to, as last answered; null otherwise. */
export function useWslMappedDriveShare(path: string | null): string | null {
  const letter = path ? (DRIVE_PATH.exec(path)?.[1].toUpperCase() ?? null) : null
  const subscribe = useCallback(
    (listener: () => void) => subscribeWslMappedDriveShare(letter, listener),
    [letter]
  )
  const current = useSyncExternalStore(subscribe, () =>
    letter ? (entries.get(letter)?.share ?? null) : null
  )
  useEffect(() => {
    if (letter) {
      refreshWslMappedDriveShare(letter)
    }
  }, [letter])
  return current
}

/** The share a drive-letter `path` maps to, as last answered, read outside render; never asks main. */
export function readWslMappedDriveShare(path: string | null): string | null {
  const letter = path ? wslMappedDriveLetterOf(path) : null
  return letter ? (entries.get(letter)?.share ?? null) : null
}

/** The drive letter a drive-letter `path` sits on, upper-cased; null for any other path. */
export function wslMappedDriveLetterOf(path: string): string | null {
  return DRIVE_PATH.exec(path)?.[1].toUpperCase() ?? null
}

/**
 * The stored share of each of `letters`, as last answered. Like the one-path hook, render reads only
 * the stored answers and an effect asks main about a letter at most once a minute, every due
 * letter in one request.
 */
export function useWslMappedDriveShares(
  letters: readonly string[]
): ReadonlyMap<string, string | null> {
  const key = letters.join(',')
  const subscribe = useCallback(
    (listener: () => void) => {
      const cleanups = [...new Set(key.split(','))].map((letter) =>
        subscribeWslMappedDriveShare(letter, listener)
      )
      return () => cleanups.forEach((cleanup) => cleanup())
    },
    [key]
  )
  const current = useSyncExternalStore(subscribe, snapshot)
  useEffect(() => {
    if (key) {
      refreshWslMappedDriveShares(key.split(','))
    }
  }, [key])
  // Built from `key`, which spells `letters`, so callers need not memoize the array.
  return useMemo(
    () =>
      new Map(
        (key ? key.split(',') : []).map((letter) => [letter, current.get(letter)?.share ?? null])
      ),
    [current, key]
  )
}
