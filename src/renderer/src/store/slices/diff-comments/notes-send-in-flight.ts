import {
  diffCommentOwnerKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import type { DiffCommentDeliverySnapshot } from '@/store/slices/diff-comments/create-diff-comments-slice'
import { createListenerSet } from '#shared/collections/listener-set'

// Hold submitted notes out of later sends until delivery settles; restore on failure and let the owner remove delivered notes.
const holds = new Map<unknown, number>()
const listeners = createListenerSet()
let version = 0

function changed(): void {
  version += 1
  listeners.notify()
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

export function isNoteInFlight(key: unknown): boolean {
  return holds.has(key)
}

export const subscribeToNotesInFlight = listeners.subscribe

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
    note.source === 'markdown' ? null : note.filePath,
    note.lineNumber,
    note.startLine ?? null,
    note.selectedText ?? null,
    note.source ?? null,
    note.updatedAt ?? null,
    note.reviewedCommit?.commitOid ?? null,
    note.reviewedCommit?.parentOid ?? null
  ])
}
