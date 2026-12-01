import {
  diffCommentOwnerKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import type { DiffCommentDeliverySnapshot } from '@/store/slices/diff-comments/create-diff-comments-slice'

// Hold submitted notes out of later sends until delivery settles; restore on failure and let the owner remove delivered notes.
const holds = new Map<unknown, number>()
// A delivered revision a protected cleanup could not prove gone, keyed by its send key. Each entry
// ends when its row incarnation dies or a host-issued list shows the exact revision gone.
type DeliveredSuppression = { ownerKey: string; id: string; isCurrent: () => boolean }
const deliveredForSession = new Map<string, DeliveredSuppression>()
const listeners = new Set<() => void>()
let version = 0

function changed(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

function reportsDelivered(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'delivered' in result
    ? result.delivered === true
    : false
}

/** Hold keys until settlement; onDelivered also handles retries whose original sender callback can no longer run. */
export function holdNotesForSend(
  keys: readonly unknown[],
  delivered: Promise<unknown>,
  onDelivered?: () => void
): void {
  if (keys.length === 0) {
    return
  }
  // Registered before the release, so delivered notes are gone before they could show again.
  void delivered.then(
    (result) => {
      if (reportsDelivered(result)) {
        onDelivered?.()
      }
    },
    () => undefined
  )
  for (const key of keys) {
    holds.set(key, (holds.get(key) ?? 0) + 1)
  }
  changed()
  const release = (): void => {
    for (const key of keys) {
      const count = (holds.get(key) ?? 1) - 1
      if (count > 0) {
        holds.set(key, count)
      } else {
        holds.delete(key)
      }
    }
    changed()
  }
  void delivered.then(release, release)
}

/** Keeps these exact delivered revisions out of Send while `isCurrent` (their row incarnation) holds. */
export function suppressDeliveredNotesForSession(
  owner: DiffCommentOwner,
  notes: readonly DiffCommentDeliverySnapshot[],
  isCurrent: () => boolean
): void {
  if (notes.length === 0) {
    return
  }
  // O(k) over held entries: dead incarnations go before the map grows, once per user-driven failure.
  for (const [key, entry] of deliveredForSession) {
    if (!entry.isCurrent()) {
      deliveredForSession.delete(key)
    }
  }
  const ownerKey = diffCommentOwnerKey(owner)
  for (const note of notes) {
    deliveredForSession.set(diffCommentSendKey(owner, note), { ownerKey, id: note.id, isCurrent })
  }
  changed()
}

/**
 * A host-issued list for this copy (a checked receipt or read, fenced against older fetches): an
 * exact revision it does not hold can never be listed again, so its suppression ends. O(1) when the
 * copy holds none; otherwise O(k + n) for k entries and n listed notes.
 */
export function releaseDeliveredNotesNotHeld(
  owner: DiffCommentOwner,
  hostNotes: readonly DiffCommentDeliverySnapshot[]
): void {
  if (deliveredForSession.size === 0) {
    return
  }
  const ownerKey = diffCommentOwnerKey(owner)
  let held: Map<string, DiffCommentDeliverySnapshot> | undefined
  let released = false
  for (const [key, entry] of deliveredForSession) {
    if (entry.ownerKey !== ownerKey) {
      continue
    }
    held ??= new Map(hostNotes.map((note) => [note.id, note]))
    const listed = held.get(entry.id)
    if (!entry.isCurrent() || !listed || diffCommentSendKey(owner, listed) !== key) {
      deliveredForSession.delete(key)
      released = true
    }
  }
  if (released) {
    changed()
  }
}

export function isDeliveredNoteSuppressed(key: string): boolean {
  const entry = deliveredForSession.get(key)
  if (!entry) {
    return false
  }
  if (entry.isCurrent()) {
    return true
  }
  // A dead incarnation's revision is never this row's again.
  deliveredForSession.delete(key)
  return false
}

/** The one Send eligibility for a note key: neither on its way to an agent nor a held-back delivered revision. */
export function isNoteSendable(key: string): boolean {
  return !isNoteInFlight(key) && !isDeliveredNoteSuppressed(key)
}

export function isNoteInFlight(key: unknown): boolean {
  return holds.has(key)
}

export function subscribeToNotesInFlight(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getNotesInFlightVersion(): number {
  return version
}

/** A note's identity for delivery: an edit makes it a new pending note, as for its removal. */
export function diffCommentSendKey(
  owner: DiffCommentOwner,
  note: DiffCommentDeliverySnapshot
): string {
  return JSON.stringify([
    diffCommentOwnerKey(owner),
    note.id,
    note.body,
    note.filePath,
    note.lineNumber,
    note.startLine ?? null,
    note.selectedText ?? null,
    note.source ?? null,
    note.updatedAt ?? null
  ])
}

/** Test seam: how many delivered revisions are still held out of Send. */
export function deliveredSuppressionCountForTests(): number {
  return deliveredForSession.size
}

/** Test seam: forget every held-back delivered revision between cases. */
export function resetDeliveredSuppressionsForTests(): void {
  deliveredForSession.clear()
}
